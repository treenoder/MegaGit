import { spawn } from 'child_process';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {
  constructor(
    public readonly args: string[],
    public readonly code: number,
    public readonly stdout: string,
    public readonly stderr: string,
  ) {
    super(stderr.trim() || stdout.trim() || `git ${args[0]} exited with code ${code}`);
    this.name = 'GitError';
  }
  /** stdout + stderr, for pattern matching (git prints conflicts to stdout, errors to stderr). */
  get output(): string {
    return this.stderr + '\n' + this.stdout;
  }
}

export interface RunOptions {
  /** Text piped to stdin. */
  input?: string;
  env?: Record<string, string>;
  /** Exit codes (besides 0) that are not errors. */
  ok?: number[];
  /** Read-only command: don't take optional locks (avoids fighting with other git processes). */
  ro?: boolean;
  /** Do not write this command to the log (noisy polling commands). */
  quiet?: boolean;
}

export interface GitLogEntry {
  cwd: string;
  args: string[];
  ms: number;
  code: number;
  stderr: string;
  quiet: boolean;
}

/** Thin, dependency-free wrapper around the git executable. */
export class Git {
  /** Extra environment for every command (askpass etc.). */
  env: Record<string, string> = {};
  onLog?: (entry: GitLogEntry) => void;

  constructor(public bin = 'git') {}

  private spawnGit(cwd: string, args: string[], opts: RunOptions): Promise<{ code: number; out: Buffer; err: string }> {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C',
        LANGUAGE: 'en',
        GIT_PAGER: '',
        GIT_EDITOR: 'true',
        ...this.env,
        ...opts.env,
      };
      if (opts.ro) env.GIT_OPTIONAL_LOCKS = '0';
      const full = ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args];
      let child;
      try {
        child = spawn(this.bin, full, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        reject(new GitError(args, -1, '', String(e)));
        return;
      }
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => out.push(d));
      child.stderr.on('data', (d: Buffer) => err.push(d));
      child.on('error', e => {
        const msg = (e as NodeJS.ErrnoException).code === 'ENOENT' ? `Git executable not found: ${this.bin}` : String(e);
        reject(new GitError(args, -1, '', msg));
      });
      child.on('close', code => {
        const stderr = Buffer.concat(err).toString('utf8');
        const c = code ?? -1;
        this.onLog?.({ cwd, args, ms: Date.now() - started, code: c, stderr, quiet: !!opts.quiet });
        resolve({ code: c, out: Buffer.concat(out), err: stderr });
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(opts.input ?? '');
    });
  }

  async run(cwd: string, args: string[], opts: RunOptions = {}): Promise<GitResult> {
    const r = await this.spawnGit(cwd, args, opts);
    const stdout = r.out.toString('utf8');
    if (r.code !== 0 && !opts.ok?.includes(r.code)) throw new GitError(args, r.code, stdout, r.err);
    return { code: r.code, stdout, stderr: r.err };
  }

  /** Raw bytes of stdout (file contents). Returns undefined when git fails (e.g. the path doesn't exist in that revision). */
  async bytes(cwd: string, args: string[]): Promise<Buffer | undefined> {
    const r = await this.spawnGit(cwd, args, { ro: true, quiet: true });
    return r.code === 0 ? r.out : undefined;
  }

  async version(): Promise<string | undefined> {
    try {
      const r = await this.run(process.cwd(), ['--version'], { quiet: true });
      return r.stdout.trim().replace(/^git version\s*/, '');
    } catch {
      return undefined;
    }
  }
}

/** Splits a long list of paths into chunks that fit into a command line on every OS. */
export function chunkPaths(paths: string[], maxChars = 6000): string[][] {
  const chunks: string[][] = [];
  let cur: string[] = [];
  let len = 0;
  for (const p of paths) {
    if (cur.length && len + p.length + 3 > maxChars) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(p);
    len += p.length + 3;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}
