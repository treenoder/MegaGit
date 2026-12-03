import { Git, GitError } from './git/exec';
import { Emitter, RepoManager } from './git/manager';
import { Repo } from './git/repo';
import { RepoStatus } from './git/types';
import { DialogResult, DialogSpec, Host, NotifyAction } from './host';
import { t } from './i18n';

export type ErrorKind =
  | 'conflict' | 'identity' | 'rejected' | 'protected' | 'dirty' | 'auth' | 'nothing' | 'lock' | 'unmerged' | 'noUpstream'
  | 'worktree' | 'unrelated' | 'network' | 'exists' | 'untrackedOverwrite' | 'badName' | 'noGit' | 'inProgress' | 'other';

export interface Explained {
  kind: ErrorKind;
  text: string;
}

/** Turns raw git output into an explanation a beginner can act on. */
export function explain(e: unknown): Explained {
  if (!(e instanceof GitError)) return { kind: 'other', text: e instanceof Error ? e.message : String(e) };
  const o = e.output;
  const has = (re: RegExp) => re.test(o);
  if (e.code === -1 && /not found/i.test(e.stderr)) return { kind: 'noGit', text: t('Git is not installed or not found. Install Git (git-scm.com) or set the "git.path" setting, then reload the window.') };
  if (has(/CONFLICT|Automatic merge failed|could not apply|after resolving the conflicts|Resolve all conflicts manually|fix conflicts and then/i))
    return { kind: 'conflict', text: t('Git stopped because of conflicts: the same lines were changed on both sides. Nothing is lost. Resolve the files in the "Conflicts" group of the Commit view, then press Continue — or press Abort to go back.') };
  if (has(/Please tell me who you are|unable to auto-detect email|empty ident name|user\.email|user\.name/i) && has(/ident|tell me who/i))
    return { kind: 'identity', text: t('Git does not know your name and email yet. They are written into every commit you make.') };
  // Branch policies: Azure DevOps (TF402455), GitHub (GH006, GH013), GitLab and Bitbucket protected branches.
  if (has(/TF402455|GH006|GH013|protected branch|repository rule violations|not allowed to push code to protected|Permission denied to update branch|branch permissions/i))
    return { kind: 'protected', text: t('The server does not accept direct pushes to this branch: it is protected, and changes get into it only through a pull request. Nothing is lost — move your commits to a new branch, push it and create a pull request.') };
  if (has(/TF401027|GenericContribute|Permission to \S+ denied to|You are not allowed to push code to this project|does not have write access/i))
    return { kind: 'auth', text: t('Your account can read this repository but is not allowed to push to it. Ask the owner of the project for write (Contribute) access, or check that you are signed in with the right account.') };
  if (has(/TF401019|Repository not found|repository '.*' not found|does not exist or you do not have permissions|The project you were looking for could not be found/i))
    return { kind: 'auth', text: t('The server says this repository does not exist or your account has no access to it. Check the address (Servers…) and that you are signed in with the right account.') };
  if (has(/\[rejected\]|non-fast-forward|fetch first|Updates were rejected|stale info/i))
    return { kind: 'rejected', text: t('Push was rejected: the server has commits that you do not have yet. Update first (this downloads them and joins them with your work), then push again.') };
  if (has(/untracked working tree files would be (overwritten|removed)/i))
    return { kind: 'untrackedOverwrite', text: t('Git refused: some of your unversioned files would be overwritten by files from the other branch. Move, delete or commit these files first.') };
  if (has(/would be overwritten by|Please commit your changes or stash them|You have unstaged changes|you have uncommitted changes|Your index contains uncommitted changes|your local changes/i))
    return { kind: 'dirty', text: t('Git refused to continue because you have uncommitted changes that would be overwritten. Commit or stash them first — nothing was changed.') };
  if (has(/Authentication failed|could not read Username|could not read Password|Permission denied \(publickey|terminal prompts disabled|HTTP 40[13]|returned error: 40[13]|Invalid username or password|access denied|TF400813|TF401444|not authorized to access this resource/i))
    return { kind: 'auth', text: t('The server did not accept your credentials. Check that you are signed in (access token or SSH key) and that you have access to this repository.') };
  if (has(/Could not resolve host|unable to access|Connection timed out|Could not read from remote repository|Failed to connect|Network is unreachable|Connection refused/i))
    return { kind: 'network', text: t('Could not reach the server. Check your internet connection, VPN and the remote address.') };
  if (has(/nothing to commit|no changes added to commit|nothing added to commit/i))
    return { kind: 'nothing', text: t('There is nothing to commit: no file is ticked or nothing has changed.') };
  if (has(/index\.lock|Unable to create '.*\.lock'|Another git process seems to be running/i))
    return { kind: 'lock', text: t('Another Git process is working in this repository right now (or crashed earlier). Wait a moment and try again. If it keeps happening, delete the file ".git/index.lock".') };
  if (has(/not fully merged/i)) return { kind: 'unmerged', text: t('The branch has commits that are not merged anywhere else.') };
  if (has(/has no upstream branch|no tracking information|no upstream configured/i))
    return { kind: 'noUpstream', text: t('This branch is not connected to a branch on the server yet.') };
  if (has(/refusing to merge unrelated histories/i))
    return { kind: 'unrelated', text: t('These two branches have no common starting point, so Git refuses to merge them. This usually means they come from different projects.') };
  const wt = /is already (?:checked out|used by worktree) at '([^']+)'/i.exec(o);
  if (wt) return { kind: 'worktree', text: t('This branch is already open in another folder of this repository (a worktree): {0}. A branch can be open in one folder at a time — work with it there, or choose another branch.', wt[1]) };
  if (has(/already exists/i)) return { kind: 'exists', text: t('That name is already taken. Choose a different one.') };
  if (has(/is not a valid (branch|tag|ref) name|not a valid ref/i)) return { kind: 'badName', text: t('That name is not allowed. Use letters, digits, "-", "_", "/" and no spaces.') };
  if (has(/(rebase|merge|cherry-pick|revert) (is )?(already )?in progress|You have not concluded your merge|unmerged files|a rebase in progress|have unmerged paths/i))
    return { kind: 'inProgress', text: t('Another operation (merge, rebase or cherry-pick) is not finished in this repository. Finish or abort it first — see the banner in the Commit view.') };
  const line = (e.stderr || e.stdout)
    .split('\n')
    .map(s => s.replace(/^(error|fatal|hint):\s*/i, '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(' ');
  return { kind: 'other', text: line || e.message };
}

export function isKind(e: unknown, ...kinds: ErrorKind[]): boolean {
  return e instanceof GitError && kinds.includes(explain(e).kind);
}

/**
 * A tick box was clicked. 'start' comes before git is asked, so every place that draws ticks (the Commit view,
 * the marks in the diff editor) can show the result at once; 'end' comes when git has done it (or refused).
 * Whole files: `paths` (a folder ends with a slash) and `on`. One block of a file: `path` and `hunk`, as it was before the click.
 */
export interface TickEvent {
  phase: 'start' | 'end';
  repo: Repo;
  paths?: string[];
  on?: boolean;
  path?: string;
  hunk?: { staged: boolean; range: string };
}

/** Saved-state key of the statuses remembered between sessions; the number changes with the shape of the data. */
const STATUS_CACHE = 'statusCache.1';

/** Shared application object: git access, repositories, IDE host, and helpers used by every operation. */
export class App {
  readonly repos: RepoManager;

  constructor(
    readonly git: Git,
    readonly host: Host,
  ) {
    this.repos = new RepoManager(git, {
      untracked: () => host.setting<string>('untrackedFiles') || 'all',
      active: () => this.isActive(),
      // The practice project of the tutorial is never remembered, and never shown from memory.
      cache: {
        load: () => {
          const all = this.sandbox ? {} : host.getState<Record<string, RepoStatus>>(STATUS_CACHE, {});
          return Object.fromEntries(Object.entries(all).filter(([, st]) => st && Array.isArray(st.files) && typeof st.state === 'string'));
        },
        save: all => {
          if (!this.sandbox) host.setState(STATUS_CACHE, all);
        },
      },
    });
  }

  /** Paths of helper executables used for scripted rebases. */
  tools = { node: process.execPath, editor: '' };
  /** Fired when a commit message should be put back into the commit box (after Undo Commit). */
  readonly onMessage = new Emitter<string>();

  /**
   * True while the interactive tutorial shows its sandbox project instead of the workspace.
   * Nothing done there may leave traces in the user's settings or saved state.
   */
  sandbox = false;
  /** Things the user did, for the tutorial: 'diff', 'log', 'fail:<kind>'… */
  readonly onActivity = new Emitter<string>();

  /** A tick box was clicked; see TickEvent. */
  readonly onTick = new Emitter<TickEvent>();

  /** Overridden by the extension: is any MegaGit UI visible? */
  isActive: () => boolean = () => true;

  get multi(): boolean {
    return this.repos.repos.length > 1;
  }

  /** Label for messages: adds the repository name when there are several. */
  label(repo: Repo): string {
    return this.multi ? `[${repo.name}] ` : '';
  }

  /**
   * Shows the preview dialog unless guidance settings say this operation can run without asking.
   * Returns the chosen values, or undefined when the user cancelled.
   */
  async preview(spec: DialogSpec): Promise<DialogResult | undefined> {
    const level = this.host.setting<string>('guidance') || 'full';
    const skipped = this.host.getState<string[]>('skipPreview', []);
    // In the tutorial sandbox every preview is shown: the previews are what the lessons teach.
    let show = spec.required || spec.danger === 2 || this.sandbox;
    if (!show) {
      if (level === 'full') show = !skipped.includes(spec.op);
      else if (level === 'risky') show = spec.danger >= 1 && !skipped.includes(spec.op);
    }
    if (!show) {
      const values: Record<string, string | boolean> = {};
      for (const f of spec.fields ?? []) values[f.id] = f.value;
      return { values, checked: spec.list?.items.filter(i => i.checked && !i.disabled).map(i => i.id) ?? [] };
    }
    const res = await this.host.dialog(this.sandbox ? { ...spec, required: true } : spec);
    if (res?.dontShowAgain && !this.sandbox && spec.danger < 2 && !spec.required && !skipped.includes(spec.op)) {
      this.host.setState('skipPreview', [...skipped, spec.op]);
    }
    return res;
  }

  /**
   * Runs an operation with a progress indicator, friendly error reporting and a refresh afterwards.
   * Returns undefined when it failed (the user has already been told why).
   */
  async run<T>(title: string, repos: Repo | Repo[], fn: () => Promise<T>): Promise<T | undefined> {
    const list = Array.isArray(repos) ? repos : [repos];
    try {
      return await this.host.progress(title, fn);
    } catch (e) {
      this.fail(e, list.length === 1 ? list[0] : undefined);
      return undefined;
    } finally {
      await Promise.all(list.map(r => this.repos.refreshNow(r, true)));
    }
  }

  fail(e: unknown, repo?: Repo): void {
    const ex = explain(e);
    this.onActivity.fire('fail:' + ex.kind);
    const detail = e instanceof GitError ? `git ${e.args.join(' ')}\n\n${(e.stderr + '\n' + e.stdout).trim()}` : undefined;
    const prefix = repo ? this.label(repo) : '';
    const actions: NotifyAction[] = [];
    if (ex.kind === 'conflict' || ex.kind === 'inProgress') {
      actions.push({ label: t('Open Commit View'), run: () => this.host.showCommitView() });
      actions.push({ label: t('How to resolve conflicts'), run: () => this.host.showGuide('conflicts') });
      this.host.notify('warn', prefix + ex.text, actions, detail);
      return;
    }
    if (ex.kind === 'auth') actions.push({ label: t('Help'), run: () => this.host.showGuide('auth') });
    this.host.notify('error', prefix + ex.text, actions, detail);
  }

  /** Success notification with an "Undo" button that moves the branch back to where it was. */
  done(repo: Repo, text: string, prevHead?: string, extra: NotifyAction[] = []): void {
    const actions = [...extra];
    if (prevHead) {
      actions.push({
        label: t('Undo'),
        run: async () => {
          const ok = await this.run(t('Undoing…'), repo, async () => {
            await repo.mutate(['reset', '--keep', prevHead]);
            return true;
          });
          if (ok) this.host.notify('info', this.label(repo) + t('Undone: the branch is back where it was.'));
        },
      });
    }
    this.host.notify('info', this.label(repo) + text, actions);
  }

  /** Chooses a repository: the only one, the one containing the active file, or asks. */
  async pickRepo(title: string, candidates: Repo[] = this.repos.repos): Promise<Repo | undefined> {
    if (candidates.length === 0) {
      this.host.notify('warn', t('No Git repository found in this workspace. Use "MegaGit: Create Git Repository" to start tracking this folder.'));
      return undefined;
    }
    if (candidates.length === 1) return candidates[0];
    const active = this.host.activeFile();
    const current = active ? this.repos.forPath(active) : undefined;
    const items = candidates.map(r => ({
      label: r.name,
      description: (r.status?.head ?? t('detached')) + (r === current ? '  •  ' + t('current file') : ''),
      detail: r.info.rel || r.root,
      icon: 'repo',
      value: r,
    }));
    if (current) items.sort((a, b) => (a.value === current ? -1 : b.value === current ? 1 : 0));
    return this.host.pick(items, { title, placeholder: t('Choose a repository') });
  }
}
