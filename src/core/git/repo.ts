import { promises as fs } from 'fs';
import * as path from 'path';
import { Git, GitError, GitResult, RunOptions, chunkPaths } from './exec';
import { LOG_FORMAT, REF_FORMAT, parseLog, parseRawNumstat, parseRefs, parseStatus } from './parse';
import { CommitDetails, CommitRow, OpState, ReflogEntry, Ref, Remote, RepoInfo, RepoStatus, Stash, StateInfo } from './types';

export interface LogQuery {
  revs: string[];
  text?: string;
  author?: string;
  days?: number;
  /** Path relative to the repo root. */
  path?: string;
  follow?: boolean;
  /** Only commits that added or removed this text in the files ("pickaxe"). */
  code?: string;
  /** History of these lines (1-based, inclusive) of `path` as it is in the starting revision. */
  lines?: [number, number];
  skip: number;
  count: number;
  order: 'date' | 'topo' | 'default';
}

/** From this many paths on, the list is passed to git through its input instead of the command line. */
const BULK_FROM = 40;

const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const readText = (p: string) => fs.readFile(p, 'utf8').then(s => s.trim(), () => '');

/** One git repository: cached state, read queries and a queue that serializes commands changing the repo. */
export class Repo {
  status?: RepoStatus;
  refs: Ref[] = [];
  /** Paths (relative, with trailing slash) of nested repositories; they are hidden from this repo's status. */
  children: string[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private netChain: Promise<unknown> = Promise.resolve();
  /** When the last command of ours that changes the repository (or talks to the server) finished. */
  workedAt = 0;

  constructor(
    public readonly git: Git,
    public readonly info: RepoInfo,
    public readonly gitDir: string,
    public readonly commonDir: string,
  ) {}

  get root(): string {
    return this.info.root;
  }
  get name(): string {
    return this.info.name;
  }
  get id(): number {
    return this.info.id;
  }
  /** Current branch name, or undefined when detached / unknown. */
  get branch(): string | undefined {
    return this.status?.head ?? undefined;
  }

  run(args: string[], opts?: RunOptions): Promise<GitResult> {
    return this.git.run(this.root, args, opts);
  }
  read(args: string[], opts?: RunOptions): Promise<GitResult> {
    return this.git.run(this.root, args, { ro: true, ...opts });
  }
  /** Runs fn after all previously queued mutating commands of this repo have finished. */
  lock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    const done = () => void (this.workedAt = Date.now());
    this.chain = next.then(done, done);
    return next;
  }
  mutate(args: string[], opts?: RunOptions): Promise<GitResult> {
    return this.lock(() => this.run(args, opts));
  }
  /**
   * A command that talks to the server (fetch, push). Such commands queue behind each other, but not behind
   * local work and not in front of it: a slow server must never hold up ticking files or committing.
   */
  net(args: string[], opts?: RunOptions): Promise<GitResult> {
    const fn = () => this.run(args, opts);
    const next = this.netChain.then(fn, fn);
    const done = () => void (this.workedAt = Date.now());
    this.netChain = next.then(done, done);
    return next;
  }
  abs(rel: string): string {
    return path.join(this.root, rel);
  }
  /** Path relative to this repo with forward slashes, or undefined when outside. */
  rel(abs: string): string | undefined {
    const r = path.relative(this.root, abs);
    if (r.startsWith('..') || path.isAbsolute(r)) return undefined;
    return r.split(path.sep).join('/');
  }

  // ------------------------------------------------------------------ status

  async loadStatus(untracked: string = 'all', limit = 5000): Promise<RepoStatus> {
    const [res, st, stashes] = await Promise.all([
      this.read(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=' + untracked], { quiet: true }),
      this.detectState(),
      this.stashCount(),
    ]);
    const p = parseStatus(res.stdout);
    let files = p.files;
    if (this.children.length) {
      files = files.filter(f => !this.children.some(c => f.path === c || f.path + '/' === c || f.path.startsWith(c)));
    }
    let truncated = 0;
    if (files.length > limit) {
      truncated = files.length - limit;
      files = files.slice(0, limit);
    }
    const info = st.info;
    if (st.state !== 'none' && st.state !== 'rebase' && !info.ours) info.ours = p.head ?? p.oid?.slice(0, 8);
    this.status = {
      head: p.head,
      oid: p.oid,
      detached: p.detached,
      upstream: p.upstream,
      ahead: p.ahead,
      behind: p.behind,
      files,
      truncated,
      state: st.state,
      stateInfo: info,
      stashes,
    };
    return this.status;
  }

  private async stashCount(): Promise<number> {
    const log = await fs.readFile(path.join(this.commonDir, 'logs', 'refs', 'stash'), 'utf8').catch(() => '');
    if (!log) return 0;
    let n = 0;
    for (let i = 0; i < log.length; i++) if (log.charCodeAt(i) === 10) n++;
    return n;
  }

  private async detectState(): Promise<{ state: OpState; info: StateInfo }> {
    const g = this.gitDir;
    const [merge, pick, revert, rbm, rba, bisect] = await Promise.all([
      exists(path.join(g, 'MERGE_HEAD')),
      exists(path.join(g, 'CHERRY_PICK_HEAD')),
      exists(path.join(g, 'REVERT_HEAD')),
      exists(path.join(g, 'rebase-merge')),
      exists(path.join(g, 'rebase-apply')),
      exists(path.join(g, 'BISECT_LOG')),
    ]);
    const info: StateInfo = {};
    if (rbm || rba) {
      const dir = path.join(g, rbm ? 'rebase-merge' : 'rebase-apply');
      const [step, total, headName, onto] = await Promise.all([
        readText(path.join(dir, rbm ? 'msgnum' : 'next')),
        readText(path.join(dir, rbm ? 'end' : 'last')),
        readText(path.join(dir, 'head-name')),
        readText(path.join(dir, 'onto')),
      ]);
      info.step = +step || undefined;
      info.total = +total || undefined;
      info.theirs = headName.replace(/^refs\/heads\//, '') || undefined;
      info.ours = this.nameOf(onto);
      return { state: 'rebase', info };
    }
    if (merge) {
      const msg = await readText(path.join(g, 'MERGE_MSG'));
      const m = /^Merge (?:remote-tracking )?(?:branch|tag|commit) '([^']+)'/.exec(msg);
      info.theirs = m ? m[1] : this.nameOf(await readText(path.join(g, 'MERGE_HEAD')));
      return { state: 'merge', info };
    }
    if (pick) {
      info.theirs = (await readText(path.join(g, 'CHERRY_PICK_HEAD'))).slice(0, 8);
      return { state: 'cherry-pick', info };
    }
    if (revert) {
      info.theirs = (await readText(path.join(g, 'REVERT_HEAD'))).slice(0, 8);
      return { state: 'revert', info };
    }
    if (bisect) return { state: 'bisect', info };
    // A series of commits stopped on a conflict and the stopped one was committed by hand:
    // the marker file is gone, but git still has the rest of the series queued and waits for "continue".
    const queued = /^(pick|revert) ([0-9a-f]+)/.exec(await readText(path.join(g, 'sequencer', 'todo')));
    if (queued) {
      info.theirs = queued[2].slice(0, 8);
      return { state: queued[1] === 'pick' ? 'cherry-pick' : 'revert', info };
    }
    return { state: 'none', info };
  }

  /** Best human name for a commit hash: a branch pointing at it, or the short hash. */
  nameOf(hash: string): string | undefined {
    if (!hash) return undefined;
    const ref = this.refs.find(r => r.hash === hash && r.kind === 'head') ?? this.refs.find(r => r.hash === hash && r.kind === 'remote');
    return ref ? ref.name : hash.slice(0, 8);
  }

  // ------------------------------------------------------------------ refs

  async loadRefs(): Promise<Ref[]> {
    const res = await this.read(['for-each-ref', '--format=' + REF_FORMAT, 'refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash'], { quiet: true });
    this.refs = parseRefs(res.stdout);
    return this.refs;
  }

  hasRef(name: string): boolean {
    return this.refs.some(r => r.name === name || r.full === name);
  }

  findRef(name: string): Ref | undefined {
    return this.refs.find(r => r.name === name || r.full === name);
  }

  // ------------------------------------------------------------------ log

  async log(q: LogQuery): Promise<CommitRow[]> {
    const args = ['log', '-z', '--format=' + LOG_FORMAT, `-n${q.count}`];
    if (q.skip) args.push(`--skip=${q.skip}`);
    if (q.order === 'date') args.push('--date-order');
    else if (q.order === 'topo') args.push('--topo-order');
    if (q.text) args.push('--grep=' + q.text, '-i', '--fixed-strings');
    if (q.author) args.push('--author=' + q.author, '-i');
    if (q.days) args.push(`--since=${q.days}.days.ago`);
    if (q.code) args.push('-S' + q.code);
    const lineLog = q.lines && q.path;
    // Line history follows renames by itself and does not accept a path filter; -s hides the patches it prints.
    if (lineLog) args.push('-s', `-L${q.lines![0]},${q.lines![1]}:${q.path}`);
    else if (q.follow) args.push('--follow');
    args.push(...q.revs);
    args.push('--');
    if (q.path && !lineLog) args.push(q.path);
    try {
      const res = await this.read(args, { quiet: q.skip > 0 });
      return parseLog(res.stdout, this.id);
    } catch (e) {
      // Empty repository (no commits yet) or a ref that doesn't exist here.
      if (e instanceof GitError && /bad revision|does not have any commits|unknown revision|bad default revision|has only \d+ lines|There is no path|no such path/i.test(e.stderr)) return [];
      throw e;
    }
  }

  async details(hash: string): Promise<CommitDetails> {
    const fmt = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%B'].join('%x1f');
    const meta = await this.read(['show', '-s', '--format=' + fmt, hash, '--'], { quiet: true });
    const f = meta.stdout.split('\x1f');
    const parents = f[1] ? f[1].split(' ') : [];
    const diffArgs = ['diff-tree', '-r', '-z', '--raw', '--numstat', '-M', '--no-commit-id'];
    if (parents.length) diffArgs.push(parents[0], hash);
    else diffArgs.push('--root', hash);
    const diff = await this.read(diffArgs, { quiet: true });
    const message = (f[8] ?? '').replace(/\s+$/, '');
    const nl = message.indexOf('\n');
    return {
      repo: this.id,
      hash: f[0],
      parents,
      author: f[2],
      email: f[3],
      authorTime: +f[4],
      committer: f[5],
      committerEmail: f[6],
      commitTime: +f[7],
      subject: nl < 0 ? message : message.slice(0, nl),
      body: nl < 0 ? '' : message.slice(nl + 1).replace(/^\n+/, ''),
      files: parseRawNumstat(diff.stdout),
    };
  }

  // ------------------------------------------------------------------ small queries

  /** Resolves a revision to a full commit hash; undefined when it doesn't exist. */
  async resolve(rev: string): Promise<string | undefined> {
    const r = await this.read(['rev-parse', '--verify', '--quiet', rev + '^{commit}'], { ok: [1, 128], quiet: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  async count(range: string): Promise<number> {
    const r = await this.read(['rev-list', '--count', ...range.split(' '), '--'], { ok: [128], quiet: true });
    return r.code === 0 ? +r.stdout.trim() : 0;
  }

  /** [commits only in a, commits only in b] */
  async aheadBehind(a: string, b: string): Promise<[number, number]> {
    const r = await this.read(['rev-list', '--left-right', '--count', `${a}...${b}`, '--'], { ok: [128], quiet: true });
    if (r.code !== 0) return [0, 0];
    const [l, rr] = r.stdout.trim().split(/\s+/);
    return [+l, +rr];
  }

  async isAncestor(a: string, b: string): Promise<boolean> {
    const r = await this.read(['merge-base', '--is-ancestor', a, b], { ok: [1, 128], quiet: true });
    return r.code === 0;
  }

  /** Short list of commits in a range (space-separated rev-list arguments): "abc1234 subject". */
  async subjects(range: string, max = 5): Promise<string[]> {
    const r = await this.read(['log', '--format=%h %s', `-n${max}`, ...range.split(' '), '--'], { ok: [128], quiet: true });
    return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  }

  async subject(rev: string): Promise<string> {
    const r = await this.read(['log', '-1', '--format=%s', rev, '--'], { ok: [128], quiet: true });
    return r.stdout.trim();
  }

  async message(rev: string): Promise<string> {
    const r = await this.read(['log', '-1', '--format=%B', rev, '--'], { ok: [128], quiet: true });
    return r.stdout.replace(/\s+$/, '');
  }

  async parents(rev: string): Promise<string[]> {
    const r = await this.read(['log', '-1', '--format=%P', rev, '--'], { ok: [128], quiet: true });
    return r.stdout.trim().split(' ').filter(Boolean);
  }

  async config(key: string): Promise<string | undefined> {
    const r = await this.read(['config', '--get', key], { ok: [1], quiet: true });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  async remotes(): Promise<Remote[]> {
    const r = await this.read(['config', '--get-regexp', '^remote\\..*\\.url$'], { ok: [1], quiet: true });
    const list: Remote[] = [];
    for (const line of r.stdout.split('\n')) {
      const m = /^remote\.(.+)\.url (.*)$/.exec(line);
      if (m) list.push({ name: m[1], url: m[2] });
    }
    return list;
  }

  async stashes(): Promise<Stash[]> {
    const r = await this.read(['stash', 'list', '-z', '--format=%gd%x1f%H%x1f%gs%x1f%ct'], { quiet: true });
    return r.stdout
      .split('\0')
      .filter(Boolean)
      .map(rec => {
        const f = rec.split('\x1f');
        const m = /\{(\d+)\}/.exec(f[0]);
        return { index: m ? +m[1] : 0, hash: f[1], message: f[2], time: +f[3] };
      });
  }

  async reflog(max = 60): Promise<ReflogEntry[]> {
    const r = await this.read(['reflog', `-n${max}`, '-z', '--format=%H%x1f%gd%x1f%gs%x1f%ct%x1f%s'], { ok: [128], quiet: true });
    return r.stdout
      .split('\0')
      .filter(Boolean)
      .map(rec => {
        const f = rec.split('\x1f');
        return { hash: f[0], selector: f[1], message: f[2], time: +f[3], subject: f[4] };
      });
  }

  /** File content at a revision (`HEAD`, a hash, or `:0`/`:1`/`:2`/`:3` for index stages). */
  show(ref: string, relPath: string): Promise<Buffer | undefined> {
    return this.git.bytes(this.root, ['show', `${ref}:${relPath}`]);
  }

  // ------------------------------------------------------------------ index

  /**
   * Runs a command over a list of paths. A long list goes to one git process through its input (git 2.26+);
   * an older git gets it in portions that fit a command line, one process per portion.
   */
  private async overPaths(args: string[], paths: string[]): Promise<void> {
    if (paths.length > BULK_FROM && Repo.listFromInput) {
      try {
        await this.run([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: paths.join('\0') + '\0' });
        return;
      } catch (e) {
        if (!(e instanceof GitError) || !/unknown option|usage: git/i.test(e.stderr)) throw e;
        Repo.listFromInput = false;
      }
    }
    for (const chunk of chunkPaths(paths)) await this.run([...args, '--', ...chunk]);
  }
  /** Does the installed git read a list of paths from its input? Assumed until it says otherwise. */
  private static listFromInput = true;

  /** Takes files out of the index and leaves them on disk: the next commit removes them from the repository. */
  async untrack(paths: string[]): Promise<void> {
    await this.lock(() => this.overPaths(['rm', '--cached', '-q', '-r', '-f'], paths));
  }

  async stage(paths: string[]): Promise<void> {
    await this.lock(() => this.overPaths(['add', '-A'], paths));
  }

  async unstage(paths: string[]): Promise<void> {
    await this.lock(async () => {
      // The status knows whether there is a first commit; git is asked only when the status is not there.
      const hasHead = this.status ? !!this.status.oid : !!(await this.resolve('HEAD'));
      await this.overPaths(hasHead ? ['reset', '-q', 'HEAD'] : ['rm', '--cached', '-q', '-r'], paths);
    });
  }
}
