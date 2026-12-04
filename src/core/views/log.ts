import { promises as fs } from 'fs';
import { ActionContext, runAction } from '../actions';
import { App } from '../app';
import { refMenu } from '../branches';
import { allServers, webRepo } from '../ops/web';
import { LogQuery, Repo } from '../git/repo';
import { CommitFile, CommitRow, LogFilter, Ref, RepoInfo } from '../git/types';
import { getLang, t } from '../i18n';
import { commitWords } from '../sides';
import { OpInfo, allOps } from '../ops/catalog';

interface Stream {
  repo: Repo;
  query: Omit<LogQuery, 'skip' | 'count'>;
  buf: CommitRow[];
  pos: number;
  skip: number;
  done: boolean;
  pages: number;
}

const FIRST_PAGE = 1000;
const NEXT_PAGE = 4000;

/**
 * One loaded log: a lazily read stream of commits per repository, merged by commit time.
 * Each repository keeps its own (topological) order, so graphs stay valid.
 */
export class LogSession {
  private streams: Stream[] = [];

  static async create(app: App, filter: LogFilter): Promise<LogSession> {
    const s = new LogSession();
    const order = (app.host.setting<string>('logOrder') || 'date') as LogQuery['order'];
    const text = filter.text?.trim();
    const isHash = !!text && /^[0-9a-f]{7,40}$/i.test(text);
    let follow = false;
    if (filter.path) follow = await fs.stat(filter.path).then(st => st.isFile(), () => false);
    for (const repo of app.repos.repos) {
      if (filter.repos?.length && !filter.repos.includes(repo.id)) continue;
      const query: Stream['query'] = { revs: [], order, author: filter.author || undefined, days: filter.days || undefined, code: filter.code?.trim() || undefined };
      if (filter.path) {
        const rel = repo.rel(filter.path);
        if (rel === undefined) continue;
        // A path inside a nested repository belongs to that repository only.
        if (app.repos.forPath(filter.path) !== repo) continue;
        if (rel) {
          query.path = rel;
          query.follow = follow;
          if (follow && filter.lines) query.lines = filter.lines;
        }
      }
      if (filter.refs?.length) {
        query.revs = filter.refs.filter(r => r.includes('..') || repo.hasRef(r) || /^[0-9a-f]{40}$/.test(r) || r === 'HEAD');
        if (!query.revs.length) continue;
      } else {
        query.revs = filter.path ? ['HEAD'] : ['HEAD', '--branches', '--remotes', '--tags'];
      }
      if (text) {
        const hash = isHash ? await repo.resolve(text) : undefined;
        if (hash) query.revs = [hash, '--no-walk'];
        else query.text = text;
      }
      s.streams.push({ repo, query, buf: [], pos: 0, skip: 0, done: false, pages: 0 });
    }
    return s;
  }

  private async fill(s: Stream): Promise<void> {
    const count = s.pages === 0 ? FIRST_PAGE : NEXT_PAGE;
    const rows = await s.repo.log({ ...s.query, skip: s.skip, count });
    s.buf = rows;
    s.pos = 0;
    s.skip += rows.length;
    s.pages++;
    if (rows.length < count) s.done = true;
  }

  async next(count: number): Promise<{ rows: CommitRow[]; done: boolean }> {
    const out: CommitRow[] = [];
    const streams = this.streams;
    while (out.length < count) {
      const empty = streams.filter(s => !s.done && s.pos >= s.buf.length);
      if (empty.length) await Promise.all(empty.map(s => this.fill(s)));
      let best: Stream | undefined;
      for (const s of streams) {
        if (s.pos < s.buf.length && (!best || s.buf[s.pos][5] > best.buf[best.pos][5])) best = s;
      }
      if (!best) break;
      if (streams.length === 1) {
        // Fast path: hand over the rest of the page.
        const take = Math.min(count - out.length, best.buf.length - best.pos);
        for (let i = 0; i < take; i++) out.push(best.buf[best.pos + i]);
        best.pos += take;
      } else {
        out.push(best.buf[best.pos++]);
      }
    }
    return { rows: out, done: streams.every(s => s.done && s.pos >= s.buf.length) };
  }
}

export interface RepoHead {
  head: string | null;
  oid: string | null;
  state: string;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export interface LogInit {
  repos: RepoInfo[];
  refs: Record<number, Ref[]>;
  heads: Record<number, RepoHead>;
  lang: string;
  ops: Record<string, OpInfo>;
  filter: LogFilter;
  select?: { repo: number; hash: string };
  showTips: boolean;
}

export function headOf(repo: Repo): RepoHead {
  const st = repo.status;
  return { head: st?.head ?? null, oid: st?.oid ?? null, state: st?.state ?? 'none', upstream: st?.upstream ?? null, ahead: st?.ahead ?? 0, behind: st?.behind ?? 0 };
}

/** Backend of the Log webview. `post` sends an event to the webview. */
export class LogBackend {
  private session?: LogSession;
  private gen = 0;
  private sigs = new Map<number, string>();
  private subs: (() => void)[] = [];
  /** Filter requested from outside (e.g. "Show History" of a file) before the webview was ready. */
  pendingFilter: LogFilter = {};
  pendingSelect?: { repo: number; hash: string };

  constructor(
    private readonly app: App,
    private readonly post: (event: string, data: unknown) => void,
  ) {
    this.subs.push(
      app.repos.onRefs.on(repo => this.refsChanged(repo)),
      app.repos.onStatus.on(repo => this.refsChanged(repo)),
      app.repos.onRepos.on(() => {
        this.sigs.clear();
        this.post('init', this.init());
      }),
    );
  }

  dispose(): void {
    for (const s of this.subs) s();
  }

  private signature(repo: Repo): string {
    const h = headOf(repo);
    return `${h.head}|${h.oid}|${h.state}|${h.ahead}|${h.behind}|` + repo.refs.map(r => r.full + r.hash.slice(0, 10) + (r.ahead ?? '') + (r.behind ?? '')).join(',');
  }

  private refsChanged(repo: Repo): void {
    const sig = this.signature(repo);
    if (this.sigs.get(repo.id) === sig) return;
    this.sigs.set(repo.id, sig);
    this.post('refs', { repo: repo.id, refs: repo.refs, head: headOf(repo) });
  }

  init(): LogInit {
    const refs: Record<number, Ref[]> = {};
    const heads: Record<number, RepoHead> = {};
    for (const r of this.app.repos.repos) {
      refs[r.id] = r.refs;
      heads[r.id] = headOf(r);
      this.sigs.set(r.id, this.signature(r));
    }
    const init: LogInit = {
      repos: this.app.repos.repos.map(r => r.info),
      refs,
      heads,
      lang: getLang(),
      ops: allOps(),
      filter: this.pendingFilter,
      select: this.pendingSelect,
      showTips: this.app.host.setting<string>('guidance') !== 'minimal',
    };
    this.pendingSelect = undefined;
    return init;
  }

  /** Changes the filter from the extension side. */
  setFilter(filter: LogFilter, select?: { repo: number; hash: string }): void {
    this.pendingFilter = filter;
    this.pendingSelect = select;
    this.post('filter', { filter, select });
  }

  async handle(method: string, p: Record<string, unknown>): Promise<unknown> {
    const app = this.app;
    switch (method) {
      case 'init':
        return this.init();
      case 'load': {
        // reset=true starts a new log with the given filter; otherwise continues the current one.
        if (p.reset || !this.session) {
          this.gen++;
          this.pendingFilter = (p.filter as LogFilter) ?? {};
          this.session = await LogSession.create(app, this.pendingFilter);
        }
        const gen = this.gen;
        const session = this.session;
        const res = await session.next((p.count as number) || FIRST_PAGE);
        return { ...res, gen, stale: gen !== this.gen };
      }
      case 'details': {
        const repo = app.repos.get(p.repo as number);
        if (!repo) return undefined;
        return repo.details(p.hash as string);
      }
      case 'diff': {
        const repo = app.repos.get(p.repo as number);
        if (!repo) return;
        const f = p.file as CommitFile;
        const hash = p.hash as string;
        const parent = p.parent as string | undefined;
        app.host.openDiff({
          repo: repo.root,
          path: f.path,
          orig: f.orig,
          left: f.status === 'A' || !parent ? 'empty' : { ref: parent },
          right: f.status === 'D' ? 'empty' : { ref: hash },
          ...commitWords(hash, f.path),
          pin: !!p.pin,
        });
        return;
      }
      case 'diffAll': {
        const repo = app.repos.get(p.repo as number);
        if (!repo) return;
        const d = await repo.details(p.hash as string);
        const parent = d.parents[0];
        app.host.openChanges(
          `${d.hash.slice(0, 8)} (${t('before → after')}): ${d.subject}`,
          d.files.map(f => ({
            repo: repo.root,
            path: f.path,
            orig: f.orig,
            left: f.status === 'A' || !parent ? 'empty' : { ref: parent },
            right: f.status === 'D' ? 'empty' : { ref: d.hash },
            ...commitWords(d.hash, f.path),
          })),
        );
        return;
      }
      case 'openFile': {
        const repo = app.repos.get(p.repo as number);
        if (repo) app.host.openFile(repo.abs(p.path as string), true);
        return;
      }
      case 'action':
        await runAction(app, p.id as string, p.ctx as ActionContext);
        return;
      case 'refMenu': {
        const repo = app.repos.get(p.repo as number);
        const ref = repo?.findRef(p.ref as string);
        return repo && ref ? refMenu(repo, ref, await webRepo(app, repo).catch(() => undefined)) : [];
      }
      case 'servers':
        return allServers(app);
      case 'openUrl': {
        const url = String(p.url ?? '');
        if (/^https?:\/\//i.test(url)) app.host.openExternal(url);
        return;
      }
      case 'refresh':
        await app.repos.refreshAll(true);
        return;
      case 'state':
        app.host.setState('log.' + p.key, p.value);
        return;
    }
    return undefined;
  }
}
