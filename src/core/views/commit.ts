import { fileHunks, toggleHunk } from '../git/hunks';
import { ActionContext, runAction, workingDiff } from '../actions';
import { generateMessage } from '../ai';
import { App } from '../app';
import { Repo } from '../git/repo';
import { FileChange, RepoInfo, RepoStatus, Stash } from '../git/types';
import { getLang, t } from '../i18n';
import { OpInfo, allOps } from '../ops/catalog';
import { CommitRequest, commit } from '../ops/commit';
import { conflictSides, openMerge } from '../ops/files';

export interface RepoState {
  info: RepoInfo;
  status: RepoStatus | null;
  /** Names of the conflict sides, for button labels. */
  sides: { ours: string; theirs: string };
  hasRemote: boolean;
  /** Git is reading the repository right now. */
  busy: boolean;
  /** The changes shown are remembered from the last session; git has not confirmed them yet. */
  stale: boolean;
}

export interface CommitInit {
  repos: RepoState[];
  lang: string;
  ops: Record<string, OpInfo>;
  messages: string[];
  showTips: boolean;
  viewMode: string;
  /** First run: show the welcome card. */
  welcome: boolean;
  /** The interactive tutorial is running: the repositories shown belong to its sandbox. */
  tutorial: boolean;
}

/** Requests that change a repository (or decide what a commit takes). */
const CHANGING = new Set(['toggle', 'toggleHunk', 'commit', 'action', 'generateMessage']);

/** Backend of the Commit webview (changed files, commit message, stashes). */
export class CommitBackend {
  private subs: (() => void)[] = [];
  private remotes = new Map<number, boolean>();
  /** What the view was last told about each repository. */
  private sent = new Map<number, string>();

  constructor(
    private readonly app: App,
    private readonly post: (event: string, data: unknown) => void,
  ) {
    this.subs.push(
      app.repos.onStatus.on(repo => {
        // Most re-reads find what was there before: the view is then only told that the files may have new content.
        const state = this.state(repo);
        const key = JSON.stringify(state);
        if (this.sent.get(repo.id) === key) return this.post('touch', repo.id);
        this.sent.set(repo.id, key);
        this.post('status', state);
      }),
      app.repos.onBusy.on(repo => this.post('busy', { id: repo.id, busy: app.repos.isBusy(repo) })),
      app.repos.onRefs.on(repo => this.remotes.set(repo.id, repo.refs.some(r => r.kind === 'remote'))),
      app.repos.onRepos.on(() => this.post('init', this.init())),
      app.onMessage.on(message => this.post('message', message)),
    );
  }

  dispose(): void {
    for (const s of this.subs) s();
  }

  private state(repo: Repo): RepoState {
    return {
      info: repo.info,
      status: repo.status ?? null,
      sides: conflictSides(repo),
      hasRemote: this.remotes.get(repo.id) ?? repo.refs.some(r => r.kind === 'remote'),
      busy: this.app.repos.isBusy(repo),
      stale: this.app.repos.isStale(repo),
    };
  }

  init(): CommitInit {
    const host = this.app.host;
    const repos = this.app.repos.repos.map(r => this.state(r));
    this.sent.clear();
    for (const s of repos) this.sent.set(s.info.id, JSON.stringify(s));
    return {
      repos,
      lang: getLang(),
      ops: allOps(),
      messages: host.getState<string[]>('messages', []),
      showTips: host.setting<string>('guidance') !== 'minimal',
      viewMode: host.getState<string>('commit.viewMode', 'tree'),
      welcome: !this.app.sandbox && !host.getState<boolean>('welcomed', false),
      tutorial: this.app.sandbox,
    };
  }

  async handle(method: string, p: Record<string, unknown>): Promise<unknown> {
    const app = this.app;
    const repo = typeof p.repo === 'number' ? app.repos.get(p.repo) : undefined;
    // Anything that changes a repository waits until git has really read it: the list on screen may still be
    // the one remembered from the last session.
    if (CHANGING.has(method)) {
      const ctxRepo = (p.ctx as ActionContext | undefined)?.repo;
      const target = repo ?? (typeof ctxRepo === 'number' ? app.repos.get(ctxRepo) : undefined);
      const repos = target ? [target] : method === 'commit' ? app.repos.repos : [];
      await Promise.all(repos.map(r => app.repos.ready(r)));
      // The view has drawn the expected result already; whatever git says next is sent in full, so that a refusal is seen.
      for (const r of repos) this.sent.delete(r.id);
    }
    switch (method) {
      case 'init':
        return this.init();
      case 'toggle': {
        // Tick / untick files: checked = "goes into the next commit" (git index).
        if (!repo) return;
        const paths = p.paths as string[];
        const tick = { repo, paths, on: !!p.on };
        app.onTick.fire({ phase: 'start', ...tick });
        try {
          if (p.on) await repo.stage(paths);
          else await repo.unstage(paths);
        } catch (e) {
          app.fail(e, repo);
        }
        app.onTick.fire({ phase: 'end', ...tick });
        await app.repos.refreshNow(repo, false);
        return;
      }
      case 'diff': {
        if (!repo) return;
        const f = p.file as FileChange;
        if (f.kind === 'untracked') app.host.openFile(repo.abs(f.path), !!p.pin);
        else if (f.kind === 'conflict') openMerge(app, repo, f.path);
        else app.host.openDiff(workingDiff(repo, f, !!p.pin));
        return;
      }
      case 'diffAll': {
        if (!repo) return;
        const files = (p.files as FileChange[]).filter(f => f.kind === 'tracked');
        if (files.length) app.host.openChanges(`${repo.name} (${t('Last commit')} → ${t('Your files')})`, files.map(f => workingDiff(repo, f)));
        return;
      }
      case 'open':
        if (repo) app.host.openFile(repo.abs(p.path as string), true);
        return;
      case 'hunks':
        return repo ? fileHunks(repo, p.path as string) : [];
      case 'toggleHunk': {
        // Partial commit: tick / untick one block of changes inside a file.
        if (!repo) return [];
        const tick = { repo, path: p.path as string, hunk: p.hunk as { staged: boolean; range: string } };
        app.onTick.fire({ phase: 'start', ...tick });
        try {
          await toggleHunk(repo, tick.path, tick.hunk);
        } catch (e) {
          app.fail(e, repo);
        }
        app.onTick.fire({ phase: 'end', ...tick });
        // The blocks are what the view waits for; the list of files follows by itself.
        void app.repos.refreshNow(repo, false);
        return fileHunks(repo, tick.path);
      }
      case 'commit':
        return commit(app, p as unknown as CommitRequest);
      case 'generateMessage':
        // The message itself arrives through app.onMessage (at once from a model, later from the agent).
        return generateMessage(app, typeof p.draft === 'string' ? p.draft : '').catch(e => {
          app.fail(e);
          return 'none';
        });
      case 'lastMessage':
        return repo ? repo.message('HEAD') : (await app.pickRepo(''))?.message('HEAD');
      case 'stashes':
        return repo ? repo.stashes() : ([] as Stash[]);
      case 'action':
        await runAction(app, p.id as string, p.ctx as ActionContext);
        return;
      case 'refresh':
        await app.repos.refreshAll(true);
        return;
      case 'state':
        app.host.setState('commit.' + p.key, p.value);
        return;
      case 'welcomed':
        app.host.setState('welcomed', true);
        if (p.level) app.host.setSetting('guidance', p.level);
        return;
      case 'messages':
        return app.host.getState<string[]>('messages', []);
    }
    return undefined;
  }
}
