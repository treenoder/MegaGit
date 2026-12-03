import { promises as fs } from 'fs';
import * as path from 'path';
import { Git } from './exec';
import { Repo } from './repo';
import { RepoInfo } from './types';

const SKIP_DIRS = new Set([
  'node_modules', 'bower_components', 'dist', 'build', 'out', 'target', 'vendor', 'venv', '__pycache__',
  'bin', 'obj', 'Pods', 'DerivedData', 'coverage', 'tmp', 'temp', 'logs',
]);

export interface FoundRepo {
  root: string;
  gitDir: string;
  commonDir: string;
  kind: RepoInfo['kind'];
}

const norm = (p: string) => p.split(path.sep).join('/');

/** Resolves the git directory for a folder that contains `.git` (a directory, or a file for submodules/worktrees). */
async function resolveGitDir(dir: string): Promise<{ gitDir: string; commonDir: string; isFile: boolean } | undefined> {
  const dotGit = path.join(dir, '.git');
  let st;
  try {
    st = await fs.stat(dotGit);
  } catch {
    return undefined;
  }
  let gitDir = dotGit;
  if (st.isFile()) {
    const text = await fs.readFile(dotGit, 'utf8').catch(() => '');
    const m = /^gitdir:\s*(.+)$/m.exec(text);
    if (!m) return undefined;
    gitDir = path.resolve(dir, m[1].trim());
  } else if (!(await fs.stat(path.join(dotGit, 'HEAD')).then(() => true, () => false))) {
    return undefined;
  }
  let commonDir = gitDir;
  const common = await fs.readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => '');
  if (common.trim()) commonDir = path.resolve(gitDir, common.trim());
  return { gitDir, commonDir, isFile: st.isFile() };
}

/**
 * Finds git repositories in the given folders: the folder itself (or the repository it lives in)
 * and repositories nested in subfolders up to `depth` levels (e.g. repos/*).
 */
export async function discoverRepos(folders: string[], depth: number, ignored: string[] = [], maxDirs = 15000, walkUp = true): Promise<FoundRepo[]> {
  const found = new Map<string, FoundRepo>();
  let budget = maxDirs;
  const ignoredSet = new Set(ignored.map(p => norm(path.resolve(p)).toLowerCase()));
  const isIgnored = (dir: string) => ignoredSet.has(norm(dir).toLowerCase());

  for (const folder of folders) {
    // The folder may be a subfolder of a repository: walk up.
    let top = await resolveGitDir(folder);
    if (!top && walkUp) {
      let cur = path.dirname(folder);
      for (let i = 0; i < 30 && cur !== path.dirname(cur); i++, cur = path.dirname(cur)) {
        const up = await resolveGitDir(cur);
        if (up) {
          if (!isIgnored(cur)) found.set(norm(cur), { root: norm(cur), gitDir: up.gitDir, commonDir: up.commonDir, kind: 'root' });
          break;
        }
      }
    } else if (top && !isIgnored(folder)) {
      found.set(norm(folder), { root: norm(folder), gitDir: top.gitDir, commonDir: top.commonDir, kind: 'root' });
    }

    // Breadth-first scan of subfolders.
    let level = [folder];
    for (let d = 0; d < depth && level.length && budget > 0; d++) {
      const next: string[] = [];
      await Promise.all(
        level.map(async dir => {
          let entries;
          try {
            entries = await fs.readdir(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
            if (budget-- <= 0) return;
            next.push(path.join(dir, e.name));
          }
        }),
      );
      await Promise.all(
        next.map(async dir => {
          const g = await resolveGitDir(dir);
          if (g && !isIgnored(dir)) {
            found.set(norm(dir), { root: norm(dir), gitDir: g.gitDir, commonDir: g.commonDir, kind: g.isFile ? 'submodule' : 'nested' });
          }
        }),
      );
      level = next;
    }
  }
  return [...found.values()].sort((a, b) => (a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
}

type Listener<T> = (arg: T) => void;
export class Emitter<T> {
  private listeners = new Set<Listener<T>>();
  on(l: Listener<T>): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  fire(arg: T): void {
    for (const l of [...this.listeners]) {
      try {
        l(arg);
      } catch (e) {
        console.error(e);
      }
    }
  }
}

export interface ManagerOptions {
  untracked: () => string;
  /** Returns true when some MegaGit UI is on screen; background refreshes are skipped otherwise. */
  active: () => boolean;
}

/** Keeps the list of repositories and their cached status/refs fresh, coalescing refresh requests. */
export class RepoManager {
  repos: Repo[] = [];
  readonly onRepos = new Emitter<void>();
  readonly onStatus = new Emitter<Repo>();
  readonly onRefs = new Emitter<Repo>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private running = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private dirty = new Set<string>();
  private folders: string[] = [];

  constructor(
    readonly git: Git,
    private readonly opts: ManagerOptions,
  ) {}

  /** `walkUp`: also accept a repository that contains the folder (off for the tutorial sandbox). */
  async discover(folders: string[], depth: number, ignored: string[] = [], walkUp = true): Promise<void> {
    this.folders = folders.map(norm);
    const found = await discoverRepos(folders, depth, ignored, undefined, walkUp);
    const old = new Map(this.repos.map(r => [r.root, r]));
    const base = this.folders;
    this.repos = found.map((f, i) => {
      const prev = old.get(f.root);
      const folder = base.find(b => f.root === b || f.root.startsWith(b + '/'));
      const rel = folder ? f.root.slice(folder.length + 1) : f.root;
      const info: RepoInfo = { id: i, root: f.root, name: path.basename(f.root), rel, kind: f.kind, color: i };
      const repo = new Repo(this.git, info, f.gitDir, f.commonDir);
      if (prev) {
        repo.status = prev.status;
        repo.refs = prev.refs;
      }
      return repo;
    });
    // Disambiguate equal folder names.
    const names = new Map<string, number>();
    for (const r of this.repos) names.set(r.info.name, (names.get(r.info.name) ?? 0) + 1);
    for (const r of this.repos) if ((names.get(r.info.name) ?? 0) > 1 && r.info.rel) r.info.name = r.info.rel;
    for (const r of this.repos) {
      r.children = this.repos.filter(c => c !== r && c.root.startsWith(r.root + '/')).map(c => c.root.slice(r.root.length + 1) + '/');
    }
    this.onRepos.fire();
    await this.refreshAll();
  }

  get(id: number): Repo | undefined {
    return this.repos[id];
  }
  byRoot(root: string): Repo | undefined {
    return this.repos.find(r => r.root === norm(root));
  }
  /** The innermost repository containing the given absolute path. */
  forPath(abs: string): Repo | undefined {
    const p = norm(abs);
    let best: Repo | undefined;
    for (const r of this.repos) {
      if ((p === r.root || p.startsWith(r.root + '/')) && (!best || r.root.length > best.root.length)) best = r;
    }
    return best;
  }

  async refreshAll(): Promise<void> {
    await Promise.all(this.repos.map(r => this.refreshNow(r, true)));
  }

  /** Refreshes status (and refs when `refs` is set) right now; concurrent calls are coalesced. */
  refreshNow(repo: Repo, refs: boolean): Promise<void> {
    const key = repo.root + (refs ? '|r' : '|s');
    const cur = this.running.get(key);
    if (cur) {
      this.again.add(key);
      return cur;
    }
    const p = (async () => {
      try {
        do {
          this.again.delete(key);
          if (refs) {
            await repo.loadRefs().catch(() => undefined);
            this.onRefs.fire(repo);
          }
          await repo.loadStatus(this.opts.untracked()).catch(() => undefined);
          this.onStatus.fire(repo);
        } while (this.again.has(key));
      } finally {
        this.running.delete(key);
      }
    })();
    this.running.set(key, p);
    return p;
  }

  /** Debounced refresh, used by file watchers. */
  schedule(repo: Repo, refs: boolean, delay = 350): void {
    // While no MegaGit view is on screen, edits of working files are only remembered;
    // changes inside .git (commit, checkout…) are still processed so the status bar stays correct.
    if (!refs && !this.opts.active()) {
      this.dirty.add(repo.root + (refs ? '|r' : '|s'));
      return;
    }
    const key = repo.root + (refs ? '|r' : '|s');
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.refreshNow(repo, refs);
      }, delay),
    );
  }

  /** Called when a MegaGit view becomes visible: performs refreshes that were skipped while hidden. */
  flushDirty(): void {
    const dirty = [...this.dirty];
    this.dirty.clear();
    for (const r of this.repos) {
      const refs = dirty.includes(r.root + '|r');
      if (refs || dirty.includes(r.root + '|s')) void this.refreshNow(r, refs);
    }
  }

  /** Classifies a file-system event and schedules the right refresh. */
  fsEvent(abs: string): void {
    const p = norm(abs);
    // Inside a git directory? (For submodules and worktrees it is not <root>/.git, so match by the real location, innermost first.)
    let owner: Repo | undefined;
    for (const r of this.repos) {
      const g = norm(r.gitDir);
      if ((p === g || p.startsWith(g + '/')) && (!owner || g.length > norm(owner.gitDir).length)) owner = r;
    }
    if (owner) {
      const inner = p.slice(norm(owner.gitDir).length + 1);
      if (inner.endsWith('.lock') || inner.startsWith('objects/') || inner.startsWith('modules/') || (inner.startsWith('logs/') && !inner.startsWith('logs/refs/stash'))) return;
      const refs = inner !== 'index' && !inner.startsWith('COMMIT_EDITMSG');
      this.schedule(owner, refs);
      return;
    }
    if (p.includes('/.git/') || p.endsWith('/.git')) return; // a git directory of a repository we do not track
    const repo = this.forPath(p);
    if (repo) this.schedule(repo, false, 600);
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
