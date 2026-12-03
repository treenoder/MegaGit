import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Git } from './exec';
import { Repo } from './repo';
import { RepoInfo, RepoStatus } from './types';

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
 * and repositories nested in subfolders up to `depth` levels.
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

/** Where the last known statuses are kept between sessions, so a window that has just opened has something to show at once. */
export interface StatusCache {
  load(): Record<string, RepoStatus>;
  save(all: Record<string, RepoStatus>): void;
}

export interface ManagerOptions {
  untracked: () => string;
  /** Returns true when some MegaGit UI is on screen; background refreshes are skipped otherwise. */
  active: () => boolean;
  /** At most this many git processes read repositories in the background at once. */
  parallel?: number;
  cache?: StatusCache;
}

/** Files per repository kept in the cache: enough for a first look, small enough to store. */
const CACHE_FILES = 500;

/**
 * Runs at most `limit` jobs at once; urgent jobs (0) go before the rest (1).
 * A project with dozens of repositories would otherwise start a hundred git processes at the same moment.
 */
class Pool {
  private readonly queues: (() => void)[][] = [[], []];
  private live = 0;
  constructor(private readonly limit: number) {}

  run<T>(priority: 0 | 1, job: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.live++;
        job()
          .then(resolve, reject)
          .finally(() => {
            this.live--;
            (this.queues[0].shift() ?? this.queues[1].shift())?.();
          });
      };
      if (this.live < this.limit) start();
      else this.queues[priority].push(start);
    });
  }
}

/**
 * What a change inside a git directory means for the views. Everything not listed is ignored: IDEs and tools keep
 * their own files there (Cursor's search index, the fsmonitor daemon, LFS…), and those say nothing about the repository.
 * 'status': only the changed files may differ. 'refs': branches, HEAD or an operation in progress may differ too.
 */
export function gitDirEvent(inner: string): 'status' | 'refs' | undefined {
  if (inner.endsWith('.lock')) return undefined;
  if (inner === 'index' || inner === 'info/exclude') return 'status';
  if (/^(HEAD|ORIG_HEAD|FETCH_HEAD|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|BISECT_LOG|MERGE_MSG|packed-refs|config|shallow)$/.test(inner)) return 'refs';
  if (/^(refs|rebase-merge|rebase-apply|sequencer)(\/|$)/.test(inner) || inner === 'logs/refs/stash') return 'refs';
  return undefined;
}

/** How many answers of "is this path ignored?" are remembered per repository. */
const IGNORE_CACHE = 4000;
/** A changed working file is looked at after this pause (an editor writes a file in several steps). */
const WORK_DELAY = 400;
/** However many events keep coming, a refresh that was asked for starts no later than this. */
const MAX_WAIT = 1500;
/** For this long after a command of ours, what the file watchers report is taken for its echo (see isEcho). */
const ECHO_MS = 1000;

/** What git said about paths that changed on disk: an ignored one (a log, build output) is no reason to read the repository again. */
interface IgnoreCache {
  /** Path (folders end with a slash) → is it ignored? */
  known: Map<string, boolean>;
  /** Ignored folders with no tracked file inside: nothing under them can ever show up among the changes. */
  dead: Set<string>;
  asking: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}

/** true: ignored, false: git shows it, undefined: git has not been asked about this path yet. */
function isIgnored(c: IgnoreCache, rel: string): boolean | undefined {
  for (let i = rel.indexOf('/'); i >= 0; i = rel.indexOf('/', i + 1)) if (c.dead.has(rel.slice(0, i + 1))) return true;
  return c.known.get(rel);
}

/** Keeps the list of repositories and their cached status/refs fresh, coalescing refresh requests. */
export class RepoManager {
  repos: Repo[] = [];
  readonly onRepos = new Emitter<void>();
  readonly onStatus = new Emitter<Repo>();
  readonly onRefs = new Emitter<Repo>();
  /** A repository started or finished being read: views show "updating" meanwhile. */
  readonly onBusy = new Emitter<Repo>();
  /** Counters for diagnostics. */
  readonly stats = { scans: 0, reloads: 0, statuses: 0, ignored: 0 };
  private readonly pool: Pool;
  private busy = new Map<string, number>();
  /** Repositories whose status was read in this session (the others show what the cache remembers). */
  private fresh = new Set<string>();
  private saveTimer?: ReturnType<typeof setTimeout>;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** When the debounced refresh was first asked for: a stream of events must not postpone it for ever. */
  private since = new Map<string, number>();
  /** When the latest refresh of each kind was asked for. */
  private started = new Map<string, number>();
  private ignores = new Map<string, IgnoreCache>();
  /** Refreshes in flight. The entry remembers WHICH object is being read: a re-scan creates new ones for the same folders. */
  private running = new Map<string, { repo: Repo; p: Promise<void>; again: boolean; loud: boolean }>();
  private dirty = new Set<string>();
  private folders: string[] = [];

  constructor(
    readonly git: Git,
    private readonly opts: ManagerOptions,
  ) {
    this.pool = new Pool(opts.parallel ?? Math.max(2, Math.min(6, os.cpus().length - 1)));
  }

  /**
   * `walkUp`: also accept a repository that contains the folder (off for the tutorial sandbox).
   * `onlyIfChanged`: a routine re-scan (a file watcher saw a `.git` appear or go) — when the same repositories
   * are found, nothing is re-read and no view is rebuilt.
   */
  async discover(folders: string[], depth: number, ignored: string[] = [], walkUp = true, onlyIfChanged = false): Promise<void> {
    const found = await discoverRepos(folders, depth, ignored, undefined, walkUp);
    this.stats.scans++;
    const same =
      onlyIfChanged &&
      folders.map(norm).join('\n') === this.folders.join('\n') &&
      found.length === this.repos.length &&
      found.every((f, i) => this.repos[i].root === f.root && this.repos[i].gitDir === f.gitDir && this.repos[i].commonDir === f.commonDir && this.repos[i].info.kind === f.kind);
    if (same) return;
    this.stats.reloads++;
    this.folders = folders.map(norm);
    const old = new Map(this.repos.map(r => [r.root, r]));
    const cached = this.opts.cache?.load() ?? {};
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
      } else if (cached[f.root]) {
        // What was here when the window was last open: shown at once and replaced as soon as git answers.
        repo.status = cached[f.root];
        this.fresh.delete(f.root);
      }
      return repo;
    });
    for (const root of [...this.fresh]) if (!this.repos.some(r => r.root === root)) this.fresh.delete(root);
    this.forgetIgnores();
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

  /** `loud`: the user asked for it (the Refresh button), so the views show that git is reading. */
  async refreshAll(loud = false): Promise<void> {
    if (loud) this.forgetIgnores();
    await Promise.all(this.repos.map(r => this.refreshNow(r, true, loud)));
  }

  /** Are the changed files of the repository being read right now? */
  isBusy(repo: Repo): boolean {
    return (this.busy.get(repo.root) ?? 0) > 0;
  }
  /** The status shown comes from the last session and has not been confirmed by git yet. */
  isStale(repo: Repo): boolean {
    return !!repo.status && !this.fresh.has(repo.root);
  }
  /** Resolves once the status of the repository has been read in this session. Actions wait for it: they must not rely on remembered data. */
  ready(repo: Repo): Promise<void> {
    if (this.fresh.has(repo.root)) return Promise.resolve();
    return this.inFlight(repo, '|r')?.p ?? this.inFlight(repo, '|s')?.p ?? this.refreshNow(repo, false);
  }

  /** The refresh of exactly this object that is running now (not of the object it replaced after a re-scan). */
  private inFlight(repo: Repo, kind: '|r' | '|s') {
    const run = this.running.get(repo.root + kind);
    return run?.repo === repo ? run : undefined;
  }

  private setBusy(repo: Repo, delta: number): void {
    const before = this.busy.get(repo.root) ?? 0;
    const after = Math.max(0, before + delta);
    if (after) this.busy.set(repo.root, after);
    else this.busy.delete(repo.root);
    if (!before !== !after) {
      // Counted per folder; told about the object shown now (a re-scan may have replaced the one being read).
      const live = this.repos.find(r => r.root === repo.root);
      if (live) this.onBusy.fire(live);
    }
  }

  /** Remembers the statuses for the next session (a moment after the last change, not on every one). */
  private saveSoon(): void {
    if (!this.opts.cache || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.saveCache(), 2000);
    (this.saveTimer as { unref?: () => void }).unref?.();
  }

  /** Writes the remembered statuses now, if any changed since the last time. */
  saveCache(): void {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const all: Record<string, RepoStatus> = {};
    for (const r of this.repos) {
      const st = r.status;
      // Only what git itself said in this session is worth remembering.
      if (!st || !this.fresh.has(r.root)) continue;
      all[r.root] = st.files.length > CACHE_FILES ? { ...st, files: st.files.slice(0, CACHE_FILES), truncated: st.truncated + st.files.length - CACHE_FILES } : st;
    }
    this.opts.cache?.save(all);
  }

  /**
   * Refreshes status (and refs when `refs` is set) right now; concurrent calls are coalesced.
   * A routine re-read is silent: "updating" is shown only while the changes are not known yet, or when the user asked (`loud`).
   */
  refreshNow(repo: Repo, refs: boolean, loud = false): Promise<void> {
    const key = repo.root + (refs ? '|r' : '|s');
    // What the file watchers have asked for so far is covered by this reading.
    for (const k of refs ? [key, repo.root + '|s'] : [key]) {
      const t = this.timers.get(k);
      if (t) clearTimeout(t);
      this.timers.delete(k);
      this.since.delete(k);
    }
    this.started.set(key, Date.now());
    const cur = this.inFlight(repo, refs ? '|r' : '|s');
    if (cur) {
      cur.again = true;
      cur.loud ||= loud;
      return cur.p;
    }
    // A refresh of the object this one replaced may still be running: it fills the old object, so this one gets its own.
    const current = () => this.repos.includes(repo);
    // Changed files are what the user is waiting for, so every status goes before any list of branches.
    // "Busy" means the changed files are being read (or wait for their turn); branches arriving later do not count.
    const status = (shown: boolean) => {
      if (shown) this.setBusy(repo, 1);
      return this.pool
        .run(0, () => repo.loadStatus(this.opts.untracked()))
        .catch(() => undefined)
        .then(() => {
          this.stats.statuses++;
          // A replaced object must not vouch for the one shown now.
          if (current()) {
            this.fresh.add(repo.root);
            this.saveSoon();
          }
          if (shown) this.setBusy(repo, -1);
        });
    };
    const loadRefs = () => this.pool.run(1, () => repo.loadRefs()).catch(() => undefined);
    /** The names of the two sides of a merge or rebase are looked up among the branches: read the state again with them. */
    const inOperation = () => !!repo.status && repo.status.state !== 'none';
    /** Views hear only about the objects they show: a replaced one finishes its reading in silence. */
    const tell = (e: Emitter<Repo>) => {
      if (current()) e.fire(repo);
    };
    const run = { repo, again: false, loud, p: Promise.resolve() };
    run.p = (async () => {
      try {
        do {
          const first = !this.fresh.has(repo.root);
          const shown = run.loud || first;
          run.again = false;
          run.loud = false;
          if (!refs) {
            await status(shown);
            tell(this.onStatus);
          } else if (first) {
            // First look at this repository: its changes are shown the moment they are known, the branches follow.
            await status(true);
            tell(this.onStatus);
            await loadRefs();
            tell(this.onRefs);
            if (inOperation()) await status(false);
            tell(this.onStatus);
          } else {
            await Promise.all([status(shown), loadRefs()]);
            if (inOperation()) await status(false);
            tell(this.onRefs);
            tell(this.onStatus);
          }
        } while (run.again && current());
      } finally {
        if (this.running.get(key) === run) this.running.delete(key);
      }
    })();
    this.running.set(key, run);
    return run.p;
  }

  /** Debounced refresh, used by file watchers. */
  schedule(repo: Repo, refs: boolean, delay = 350): void {
    // While no MegaGit view is on screen, edits of working files are only remembered;
    // changes inside .git (commit, checkout…) are still processed so the status bar stays correct.
    if (!refs && !this.opts.active()) {
      this.dirty.add(repo.root + (refs ? '|r' : '|s'));
      return;
    }
    if (this.isEcho(repo, refs)) return;
    const key = repo.root + (refs ? '|r' : '|s');
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    const now = Date.now();
    const first = this.since.get(key) ?? now;
    this.since.set(key, first);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.since.delete(key);
        // The repositories may have been re-scanned while the timer was waiting: refresh the object shown now.
        const live = this.repos.find(r => r.root === repo.root);
        if (live) void this.refreshNow(live, refs);
      }, Math.max(0, Math.min(delay, first + MAX_WAIT - now))),
    );
  }

  /**
   * File watchers report what our own git command has just done a moment after it finished. When the repository
   * has been read since that command ended, the reading has seen the change and the report is only its echo.
   */
  private isEcho(repo: Repo, refs: boolean): boolean {
    const own = repo.workedAt;
    if (!own || Date.now() - own > ECHO_MS) return false;
    const read = Math.max(this.started.get(repo.root + '|r') ?? 0, refs ? 0 : this.started.get(repo.root + '|s') ?? 0);
    return read >= own;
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
    const within = (dir: string) => p === dir || p.startsWith(dir + '/');
    // Inside a git directory? (For submodules and worktrees it is not <root>/.git, so match by the real location, innermost first.)
    let owner: Repo | undefined;
    for (const r of this.repos) {
      const g = norm(r.gitDir);
      if (within(g) && (!owner || g.length > norm(owner.gitDir).length)) owner = r;
    }
    if (owner) {
      const inner = p.slice(norm(owner.gitDir).length + 1);
      const kind = gitDirEvent(inner);
      // New ignore rules, or a file became tracked: what was learnt about ignored paths may no longer hold.
      if (kind === 'status') this.ignores.delete(owner.root);
      if (kind) this.schedule(owner, kind === 'refs');
    }
    // Worktrees keep their branches, stashes and settings in the git directory of the main repository.
    for (const r of this.repos) {
      const common = norm(r.commonDir);
      if (r === owner || common === norm(r.gitDir) || !within(common)) continue;
      if (/^(refs\/|packed-refs$|config$|FETCH_HEAD$|logs\/refs\/stash$)/.test(p.slice(common.length + 1))) this.schedule(r, true);
    }
    if (owner || p.includes('/.git/') || p.endsWith('/.git')) return; // the rest of a git directory says nothing about the files
    const repo = this.forPath(p);
    if (repo) this.workEvent(repo, p.slice(repo.root.length + 1));
  }

  /** A file of the working folder changed on disk. */
  private workEvent(repo: Repo, rel: string): void {
    if (!this.opts.active()) return this.schedule(repo, false); // only remembered until a view is on screen
    if (this.isEcho(repo, false)) return;
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    if (!rel || name === '.gitignore') {
      this.ignores.delete(repo.root);
      return this.schedule(repo, false, WORK_DELAY);
    }
    let c = this.ignores.get(repo.root);
    if (!c) this.ignores.set(repo.root, (c = { known: new Map(), dead: new Set(), asking: new Set() }));
    const verdict = isIgnored(c, rel);
    if (verdict) {
      this.stats.ignored++;
      return;
    }
    if (verdict === false) return this.schedule(repo, false, WORK_DELAY);
    // Not seen before: git is asked once (for everything that changed in the same moment) and the answer is remembered.
    c.asking.add(rel);
    const cache = c;
    c.timer ??= setTimeout(() => void this.askIgnored(repo, cache), 40);
  }

  private async askIgnored(repo: Repo, c: IgnoreCache): Promise<void> {
    c.timer = undefined;
    const paths = [...c.asking];
    c.asking.clear();
    if (this.ignores.get(repo.root) !== c || !this.repos.includes(repo)) {
      // The rules or the repositories changed meanwhile: just read the repository.
      const live = this.repos.find(r => r.root === repo.root);
      if (live) this.schedule(live, false, WORK_DELAY);
      return;
    }
    const folders = (p: string) => {
      const out: string[] = [];
      for (let i = p.indexOf('/'); i >= 0 && i < p.length - 1; i = p.indexOf('/', i + 1)) out.push(p.slice(0, i + 1));
      return out;
    };
    const query = new Set<string>();
    for (const p of paths) {
      query.add(p);
      for (const d of folders(p)) if (!c.known.has(d)) query.add(d);
    }
    try {
      const res = await repo.read(['check-ignore', '-z', '--stdin'], { input: [...query].join('\0') + '\0', ok: [1], quiet: true });
      const ignored = new Set(res.stdout.split('\0').filter(Boolean));
      if (c.known.size + query.size > IGNORE_CACHE) c.known.clear();
      for (const q of query) c.known.set(q, ignored.has(q));
      // The outermost ignored folder of each path: when git tracks nothing inside, the whole folder is of no interest.
      const tops = new Set<string>();
      for (const p of paths) {
        const top = folders(p).find(d => c.known.get(d));
        if (top && !c.dead.has(top) && !c.known.has(top + '*')) tops.add(top);
      }
      for (const d of tops) {
        const tracked = await repo.read(['ls-files', '-z', '--', d], { quiet: true });
        if (tracked.stdout) c.known.set(d + '*', true); // a marker: this folder has been looked into
        else c.dead.add(d);
      }
    } catch {
      // Git could not say (a path behind a symbolic link or inside a submodule): such paths always count as changes.
      for (const p of paths) c.known.set(p, false);
    }
    const seen = paths.filter(p => isIgnored(c, p) !== true).length;
    this.stats.ignored += paths.length - seen;
    if (seen) this.schedule(repo, false, WORK_DELAY);
  }

  private forgetIgnores(): void {
    for (const c of this.ignores.values()) if (c.timer) clearTimeout(c.timer);
    this.ignores.clear();
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.forgetIgnores();
    this.saveCache(); // the window is closing: keep what is known for the next one
  }
}
