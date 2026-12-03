import { fileHunks, toggleHunk } from '../git/hunks';
import { ActionContext, runAction, workingDiff } from '../actions';
import { App } from '../app';
import { Repo } from '../git/repo';
import { FileChange, RepoInfo, RepoStatus, Stash } from '../git/types';
import { getLang } from '../i18n';
import { OpInfo, allOps } from '../ops/catalog';
import { CommitRequest, commit } from '../ops/commit';
import { conflictSides, openMerge } from '../ops/files';

export interface RepoState {
  info: RepoInfo;
  status: RepoStatus | null;
  /** Names of the conflict sides, for button labels. */
  sides: { ours: string; theirs: string };
  hasRemote: boolean;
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

/** Backend of the Commit webview (changed files, commit message, stashes). */
export class CommitBackend {
  private subs: (() => void)[] = [];
  private remotes = new Map<number, boolean>();

  constructor(
    private readonly app: App,
    private readonly post: (event: string, data: unknown) => void,
  ) {
    this.subs.push(
      app.repos.onStatus.on(repo => this.post('status', this.state(repo))),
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
    };
  }

  init(): CommitInit {
    const host = this.app.host;
    return {
      repos: this.app.repos.repos.map(r => this.state(r)),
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
    switch (method) {
      case 'init':
        return this.init();
      case 'toggle': {
        // Tick / untick files: checked = "goes into the next commit" (git index).
        if (!repo) return;
        const paths = p.paths as string[];
        try {
          if (p.on) await repo.stage(paths);
          else await repo.unstage(paths);
        } catch (e) {
          app.fail(e, repo);
        }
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
        if (files.length) app.host.openChanges(`${repo.name}: ${files.length}`, files.map(f => workingDiff(repo, f)));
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
        try {
          await toggleHunk(repo, p.path as string, p.hunk as { staged: boolean; range: string });
        } catch (e) {
          app.fail(e, repo);
        }
        await app.repos.refreshNow(repo, false);
        return fileHunks(repo, p.path as string);
      }
      case 'commit':
        return commit(app, p as unknown as CommitRequest);
      case 'lastMessage':
        return repo ? repo.message('HEAD') : (await app.pickRepo(''))?.message('HEAD');
      case 'stashes':
        return repo ? repo.stashes() : ([] as Stash[]);
      case 'action':
        await runAction(app, p.id as string, p.ctx as ActionContext);
        return;
      case 'refresh':
        await app.repos.refreshAll();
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
