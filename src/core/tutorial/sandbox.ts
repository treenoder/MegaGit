// The tutorial sandbox: a throwaway folder with a practice project, a fake "server" and a fake teammate.
// Everything a lesson creates lives under one root folder, so removing that folder removes every trace.
import { promises as fs, readdirSync, rmSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Git } from '../git/exec';

export interface Person {
  name: string;
  email: string;
}

export const MARIA: Person = { name: 'Maria Petrova', email: 'maria@example.com' };
export const TOM: Person = { name: 'Tom Baker', email: 'tom@example.com' };

/** Name of the practice project (and of its folder). */
export const PROJECT = 'coffee-shop';

const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 120 } as const;

/**
 * Git settings forced inside the sandbox, so that the user's own configuration (commit signing, hooks,
 * a global ignore file, line-ending conversion…) cannot break a lesson. Passed through the environment:
 * nothing is written to any configuration file.
 */
export function sandboxEnv(root: string): Record<string, string> {
  const nowhere = path.join(root, 'none').split(path.sep).join('/');
  const config: [string, string][] = [
    ['commit.gpgsign', 'false'],
    ['tag.gpgsign', 'false'],
    ['core.autocrlf', 'false'],
    ['core.safecrlf', 'false'],
    ['core.fsmonitor', 'false'],
    ['core.hooksPath', nowhere],
    ['core.excludesFile', nowhere],
    ['init.defaultBranch', 'main'],
    ['merge.conflictStyle', 'merge'],
    ['rerere.enabled', 'false'],
    ['protocol.file.allow', 'always'],
  ];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(config.length) };
  config.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Removes sandboxes left behind by windows that crashed or were killed. */
export async function cleanStale(base: string): Promise<void> {
  const entries = await fs.readdir(base).catch(() => [] as string[]);
  for (const name of entries) {
    const m = /^s(\d+)$/.exec(name);
    if (m && (+m[1] === process.pid || alive(+m[1]))) continue; // in use by this or another window
    await fs.rm(path.join(base, name), RM).catch(() => undefined);
  }
  if (!(await fs.readdir(base).catch(() => ['x'])).length) await fs.rmdir(base).catch(() => undefined);
}

export interface StatusLine {
  /** Index (ticked) state: ' ' when unchanged, '?' for an unversioned file. */
  x: string;
  /** Working-file state. */
  y: string;
  path: string;
}

export class Sandbox {
  /** The practice project: the only folder MegaGit shows while the tutorial runs. */
  readonly project: string;
  /** Bare repository that plays the server. */
  readonly server: string;
  /** A teammate's clone, used to push "their" commits to the server. */
  readonly mate: string;
  /** Author of the commits made "by you" in prepared history. */
  me: Person = { name: 'You', email: 'you@example.com' };
  private clock = 0;
  private readonly env: Record<string, string>;

  constructor(
    readonly git: Git,
    readonly root: string,
  ) {
    this.project = path.join(root, PROJECT);
    this.server = path.join(root, 'server', PROJECT + '.git');
    this.mate = path.join(root, 'teammate', PROJECT);
    this.env = sandboxEnv(root);
  }

  // ------------------------------------------------------------------ life cycle

  /** Empties the sandbox (creating it when needed). The root folder itself stays, so watchers keep working. */
  async prepare(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    for (const name of await fs.readdir(this.root)) await fs.rm(path.join(this.root, name), RM);
    await fs.mkdir(this.project, { recursive: true });
    this.clock = Math.floor(Date.now() / 1000) - 5 * 86400;
    const name = await this.git.run(this.root, ['config', '--get', 'user.name'], { ok: [1, 128], quiet: true }).catch(() => undefined);
    const email = await this.git.run(this.root, ['config', '--get', 'user.email'], { ok: [1, 128], quiet: true }).catch(() => undefined);
    this.me = {
      name: name?.stdout.trim() || os.userInfo().username || 'You',
      email: email?.stdout.trim() || 'you@example.com',
    };
  }

  async destroy(): Promise<void> {
    await fs.rm(this.root, RM).catch(() => undefined);
    const base = path.dirname(this.root);
    if (!(await fs.readdir(base).catch(() => ['x'])).length) await fs.rmdir(base).catch(() => undefined);
  }

  /** Last-chance removal when the window closes. */
  destroySync(): void {
    try {
      rmSync(this.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 60 });
      const base = path.dirname(this.root);
      if (!readdirSync(base).length) rmSync(base, { recursive: true, force: true });
    } catch {
      /* cleaned on the next start by cleanStale() */
    }
  }

  // ------------------------------------------------------------------ files

  abs(rel: string, base = this.project): string {
    return path.join(base, rel);
  }

  async write(rel: string, content: string, base = this.project): Promise<void> {
    const file = this.abs(rel, base);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  /** File content, or '' when the file does not exist. */
  read(rel: string, base = this.project): Promise<string> {
    return fs.readFile(this.abs(rel, base), 'utf8').catch(() => '');
  }

  exists(rel: string, base = this.project): Promise<boolean> {
    return fs.stat(this.abs(rel, base)).then(() => true, () => false);
  }

  // ------------------------------------------------------------------ git

  /** Runs git in the sandbox and returns its output. `who` is the author for commands that create commits. */
  async run(args: string[], cwd = this.project, who: Person = this.me): Promise<string> {
    this.clock = Math.min(this.clock + 3 * 3600 + 420, Math.floor(Date.now() / 1000) - 60);
    const date = `${this.clock} +0000`;
    const env = {
      ...this.env,
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    };
    return (await this.git.run(cwd, args, { env, quiet: true })).stdout.trim();
  }

  /** Exit code of a read-only git command (0 = yes for the yes/no questions git answers this way). */
  async code(args: string[], cwd = this.project): Promise<number> {
    try {
      return (await this.git.run(cwd, args, { env: this.env, ro: true, quiet: true, ok: [1, 2, 128, 129] })).code;
    } catch {
      return -1;
    }
  }

  /** Output of a read-only git command, or '' when it fails. */
  async ask(args: string[], cwd = this.project, trim = true): Promise<string> {
    try {
      const r = await this.git.run(cwd, args, { env: this.env, ro: true, quiet: true, ok: [1, 128, 129] });
      return r.code !== 0 ? '' : trim ? r.stdout.trim() : r.stdout;
    } catch {
      return '';
    }
  }

  // ------------------------------------------------------------------ building blocks for lessons

  async init(cwd = this.project): Promise<void> {
    await fs.mkdir(cwd, { recursive: true });
    await this.run(['init', '-q'], cwd);
    // Git older than 2.28 ignores init.defaultBranch.
    await this.run(['symbolic-ref', 'HEAD', 'refs/heads/main'], cwd);
  }

  /** Writes the files (null deletes one), ticks everything and commits. Returns the new commit. */
  async commit(message: string, files: Record<string, string | null> = {}, who: Person = this.me, cwd = this.project): Promise<string> {
    for (const [rel, content] of Object.entries(files)) {
      if (content === null) await fs.rm(this.abs(rel, cwd), { force: true });
      else await this.write(rel, content, cwd);
    }
    await this.run(['add', '-A'], cwd, who);
    await this.run(['commit', '-q', '-m', message], cwd, who);
    return this.run(['rev-parse', 'HEAD'], cwd);
  }

  /** Creates the "server", connects the project to it and uploads the current branch. */
  async addServer(): Promise<void> {
    await fs.mkdir(this.server, { recursive: true });
    await this.run(['init', '-q', '--bare'], this.server);
    await this.run(['symbolic-ref', 'HEAD', 'refs/heads/main'], this.server);
    await this.run(['remote', 'add', 'origin', this.server.split(path.sep).join('/')]);
    await this.run(['push', '-q', '-u', 'origin', 'main']);
    await fs.mkdir(path.dirname(this.mate), { recursive: true });
    await this.run(['clone', '-q', this.server.split(path.sep).join('/'), this.mate], path.dirname(this.mate));
  }

  /** A teammate commits and pushes to the server. Your project does not know about it until it fetches. */
  async mateCommit(message: string, files: Record<string, string | null>, who: Person = MARIA): Promise<string> {
    await this.run(['fetch', '-q', 'origin'], this.mate);
    await this.run(['reset', '-q', '--hard', 'origin/main'], this.mate);
    const hash = await this.commit(message, files, who, this.mate);
    await this.run(['push', '-q', 'origin', 'HEAD:main'], this.mate, who);
    return hash;
  }

  // ------------------------------------------------------------------ questions that step checks ask

  /** Current commit, or '' when there is none (or no repository). */
  head(cwd = this.project): Promise<string> {
    return this.ask(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], cwd);
  }

  rev(name: string, cwd = this.project): Promise<string> {
    return this.ask(['rev-parse', '--verify', '--quiet', name + '^{commit}'], cwd);
  }

  /** Current branch, or '' when detached / no repository. */
  branch(cwd = this.project): Promise<string> {
    return this.ask(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd);
  }

  /** Commit the server has on `main`. */
  serverHead(): Promise<string> {
    return this.ask(['rev-parse', '--verify', '--quiet', 'refs/heads/main'], this.server);
  }

  async count(range: string, cwd = this.project): Promise<number> {
    return +(await this.ask(['rev-list', '--count', ...range.split(' '), '--'], cwd)) || 0;
  }

  /** Is commit `a` part of the history of `b`? */
  async within(a: string, b: string, cwd = this.project): Promise<boolean> {
    return !!a && !!b && (await this.code(['merge-base', '--is-ancestor', a, b], cwd)) === 0;
  }

  async status(cwd = this.project): Promise<StatusLine[]> {
    const out = await this.ask(['status', '--porcelain', '--untracked-files=all', '-z'], cwd, false); // leading spaces matter
    const lines: StatusLine[] = [];
    const parts = out.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const rec = parts[i];
      if (rec.length < 4) continue;
      lines.push({ x: rec[0], y: rec[1], path: rec.slice(3) });
      if (rec[0] === 'R' || rec[0] === 'C') i++; // the original name follows
    }
    return lines;
  }

  /** Does the file have changes that are not committed (ticked or not)? */
  async changed(file: string, cwd = this.project): Promise<boolean> {
    return (await this.status(cwd)).some(s => s.path === file);
  }

  /** Files changed by a commit. */
  async filesOf(rev: string, cwd = this.project): Promise<string[]> {
    return (await this.ask(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', rev], cwd)).split('\n').filter(Boolean).sort();
  }

  /** Is `file` identical in two commits? Without `file`: are the whole snapshots identical? */
  async same(a: string, b: string, file?: string, cwd = this.project): Promise<boolean> {
    return !!a && !!b && (await this.code(['diff', '--quiet', a, b, '--', ...(file ? [file] : [])], cwd)) === 0;
  }

  subject(rev: string, cwd = this.project): Promise<string> {
    return this.ask(['log', '-1', '--format=%s', rev, '--'], cwd);
  }

  async stashes(cwd = this.project): Promise<number> {
    return (await this.ask(['stash', 'list'], cwd)).split('\n').filter(Boolean).length;
  }

  /** Is a merge stopped in the middle? */
  merging(cwd = this.project): Promise<boolean> {
    return fs.stat(path.join(cwd, '.git', 'MERGE_HEAD')).then(() => true, () => false);
  }
}
