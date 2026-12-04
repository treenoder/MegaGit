// Single entry point for user actions coming from webviews, menus and the command palette.
import { resolveWithAgent } from './ai';
import { App } from './app';
import { toHeadLines } from './git/hunks';
import { parseNameStatus } from './git/parse';
import { Repo } from './git/repo';
import { FileChange } from './git/types';
import { DiffRequest } from './host';
import { t } from './i18n';
import * as branch from './ops/branch';
import * as files from './ops/files';
import * as history from './ops/history';
import * as misc from './ops/misc';
import * as sync from './ops/sync';
import * as web from './ops/web';
import * as worktree from './ops/worktree';

export interface ActionContext {
  /** Selected lines of the file in `path` (1-based, inclusive). */
  lines?: [number, number];
  repo?: number;
  hashes?: string[];
  ref?: string;
  files?: FileChange[];
  index?: number;
  path?: string;
  /** A folder of the repository (relative to its root) the action is about, instead of `files`. */
  dir?: string;
}

/** Actions that apply to all repositories when no repository is given. */
const ALL_REPOS = new Set(['fetch', 'update', 'push']);

export async function runAction(app: App, id: string, ctx: ActionContext = {}): Promise<void> {
  try {
    await dispatch(app, id, ctx);
  } catch (e) {
    app.fail(e, ctx.repo !== undefined ? app.repos.get(ctx.repo) : undefined);
  }
}

async function dispatch(app: App, id: string, ctx: ActionContext): Promise<void> {
  const h = app.host;
  if (id === 'guide') return h.showGuide(ctx.ref);
  if (id === 'showLog') return h.showLog(ctx.ref ? { refs: [ctx.ref], repos: ctx.repo !== undefined ? [ctx.repo] : undefined } : undefined);

  let repo = ctx.repo !== undefined ? app.repos.get(ctx.repo) : undefined;
  if (ALL_REPOS.has(id)) {
    const repos = repo ? [repo] : app.repos.repos;
    if (!repos.length) return void (await app.pickRepo(''));
    if (id === 'fetch') return sync.fetch(app, repos);
    if (id === 'update') return sync.update(app, repos);
    return sync.push(app, repos);
  }
  if (id === 'checkoutAll') return ctx.ref ? branch.checkoutEverywhere(app, ctx.ref) : undefined;
  // 'New Branch' offers a checklist of repositories itself.
  if (!repo && id === 'newBranch' && app.multi) repo = app.repos.repos[0];
  if (!repo) {
    // Prefer the repository that is in the middle of an operation for continue/abort/skip.
    const busy = app.repos.repos.filter(r => r.status && r.status.state !== 'none');
    const candidates = ['continue', 'abort', 'skip', 'agentResolve'].includes(id) && busy.length ? busy : app.repos.repos;
    repo = await app.pickRepo(actionTitle(id), candidates);
    if (!repo) return;
  }
  const hash = ctx.hashes?.[0];
  const ref = ctx.ref;
  const fl = ctx.files ?? [];
  switch (id) {
    // ---- repository
    case 'forcePush': return sync.forcePush(app, repo);
    case 'newBranch': return branch.newBranch(app, repo);
    case 'stash': return files.stashSave(app, repo);
    case 'unstash': return files.unstash(app, repo);
    case 'recover': return misc.recover(app, repo);
    case 'remotes': return misc.manageRemotes(app, repo);
    case 'identity': return void (await misc.setIdentity(app, repo));
    case 'continue': return misc.continueOp(app, repo);
    case 'abort': return misc.abortOp(app, repo);
    case 'skip': return misc.skipOp(app, repo);
    case 'undoCommit': return history.undoCommit(app, repo);
    case 'newTag': return history.createTag(app, repo);
    case 'interactiveRebase': return history.interactiveRebase(app, repo, ctx.hashes?.[0]);
    case 'worktrees': return worktree.manageWorktrees(app, repo);
    case 'addWorktree': return worktree.addWorktree(app, repo, ctx.ref);
    // ---- refs
    case 'checkout': return ref ? void (await branch.checkout(app, repo, ref)) : undefined;
    case 'newBranchFrom': return branch.newBranch(app, repo, ref ?? hash);
    case 'updateBranch': return ref ? sync.updateBranch(app, repo, ref) : undefined;
    case 'merge': return ref ? branch.merge(app, repo, ref) : undefined;
    case 'rebase': return ref ? branch.rebase(app, repo, ref) : undefined;
    case 'renameBranch': return ref ? branch.renameBranch(app, repo, ref) : undefined;
    case 'deleteBranch': return ref ? branch.deleteBranch(app, repo, ref) : undefined;
    case 'deleteTag': return ref ? history.deleteTag(app, repo, ref) : undefined;
    case 'pushTag': return ref ? history.pushTag(app, repo, ref) : undefined;
    case 'compareLog':
      if (ref) h.showLog({ refs: [`${branch.headName(repo)}..${ref}`], repos: [repo.id] });
      return;
    case 'compareWorking': return compareWithWorking(app, repo, ref ?? hash ?? 'HEAD');
    // ---- commits
    case 'copyHash': return hash ? h.copy(ctx.hashes!.join('\n')) : undefined;
    case 'checkoutRevision': return hash ? void (await branch.checkoutRevision(app, repo, hash)) : undefined;
    case 'newTagAt': return history.createTag(app, repo, hash);
    case 'cherryPick': return ctx.hashes?.length ? history.cherryPick(app, repo, ctx.hashes) : undefined;
    case 'revert': return hash ? history.revert(app, repo, hash) : undefined;
    case 'reset': return hash ? history.reset(app, repo, hash) : undefined;
    case 'reword': return hash ? history.reword(app, repo, hash) : undefined;
    case 'squash': return history.squash(app, repo, ctx.hashes ?? []);
    case 'drop': return hash ? history.drop(app, repo, hash) : undefined;
    case 'patchCopy': return ctx.hashes?.length ? history.createPatch(app, repo, ctx.hashes, true) : undefined;
    case 'patchSave': return ctx.hashes?.length ? history.createPatch(app, repo, ctx.hashes, false) : undefined;
    // ---- files
    case 'rollback': return files.rollback(app, repo, fl);
    case 'delete': return files.deleteFiles(app, repo, fl);
    case 'ignore': return files.ignore(app, repo, fl.map(f => f.path), ctx.dir);
    case 'stashFiles': return files.stashSave(app, repo, fl.map(f => f.path));
    case 'acceptOurs': return files.acceptSide(app, repo, fl.map(f => f.path), 'ours');
    case 'acceptTheirs': return files.acceptSide(app, repo, fl.map(f => f.path), 'theirs');
    case 'markResolved': return files.markResolved(app, repo, fl.map(f => f.path));
    case 'agentResolve': return resolveWithAgent(app, repo, fl.map(f => f.path));
    case 'openMerge': return fl[0] ? files.openMerge(app, repo, fl[0].path) : undefined;
    case 'history': {
      const p = ctx.path ?? (fl[0] ? repo.abs(fl[0].path) : undefined);
      if (!p) return;
      if (!ctx.lines) return h.showLog({ path: p, repos: [repo.id] });
      // History of the selected lines: they are counted in the last commit, not in the file being edited.
      const lines = await toHeadLines(repo, repo.rel(p) ?? p, ctx.lines);
      if (!lines) return h.notify('info', t('The selected lines are new: they are not committed yet, so they have no history.'));
      return h.showLog({ path: p, lines, repos: [repo.id] });
    }
    case 'copyPath': return h.copy(fl.map(f => f.path).join('\n'));
    // ---- one file from another commit, branch or tag
    case 'fileFromRevision':
    case 'compareFileWith': {
      const rel = ctx.path ? repo.rel(ctx.path) : fl[0]?.path;
      if (!rel) return;
      return id === 'compareFileWith' ? files.compareFileWith(app, repo, rel, hash ?? ref) : files.fileFromRevision(app, repo, rel, hash ?? ref);
    }
    case 'revertFileChanges': return hash && fl[0] ? files.revertFileChanges(app, repo, hash, fl[0].path) : undefined;
    // ---- pages on the server (GitHub, Azure DevOps, GitLab…)
    case 'openOnServer':
    case 'copyServerLink': {
      const copy = id === 'copyServerLink';
      const rel = ctx.path ? repo.rel(ctx.path) : fl[0]?.path;
      if (hash) return web.openCommitOnServer(app, repo, hash, copy);
      if (rel) return web.openFileOnServer(app, repo, rel, ctx.lines, copy);
      return web.openBranchOnServer(app, repo, ref ?? repo.status?.head ?? 'HEAD');
    }
    case 'createPullRequest': return web.createPullRequest(app, repo, ref);
    case 'moveToNewBranch': return branch.moveToNewBranch(app, repo);
    // ---- stashes
    case 'stashPop': return files.stashApply(app, repo, ctx.index ?? 0, true);
    case 'stashApply': return files.stashApply(app, repo, ctx.index ?? 0, false);
    case 'stashDrop': return files.stashDrop(app, repo, ctx.index ?? 0);
    case 'stashShow': return files.stashShow(app, repo, ctx.index ?? 0);
  }
}

function actionTitle(id: string): string {
  switch (id) {
    case 'newBranch': return t('New branch');
    case 'stash': return t('Stash changes');
    case 'unstash': return t('Unstash changes');
    case 'recover': return t('Recover earlier state');
    case 'undoCommit': return t('Undo last commit');
    case 'remotes': return t('Servers (remotes)');
    case 'createPullRequest': return t('Create pull request');
    case 'interactiveRebase': return t('Rework commits');
    case 'worktrees': return t('Worktrees');
    case 'agentResolve': return t('Resolve conflicts with the agent');
    case 'openOnServer': return t('Open on server');
    case 'moveToNewBranch': return t('Move commits to a new branch');
    default: return 'MegaGit';
  }
}

/** Opens a multi-file diff between a revision and the files on disk. */
export async function compareWithWorking(app: App, repo: Repo, rev: string): Promise<void> {
  const res = await repo.read(['diff', '--name-status', '-z', '-M', rev, '--']);
  const list = parseNameStatus(res.stdout);
  const label = rev.length === 40 ? rev.slice(0, 8) : rev;
  if (!list.length) {
    app.host.notify('info', t('No differences: your files are identical to {0}.', label));
    return;
  }
  const reqs: DiffRequest[] = list.map(f => ({
    repo: repo.root,
    path: f.path,
    orig: f.orig,
    left: f.status === 'A' ? 'empty' : { ref: rev },
    right: f.status === 'D' ? 'empty' : 'working',
    compare: true,
    names: { left: label },
  }));
  app.host.openChanges(t('{0} ↔ your files', label), reqs);
}

/** Diff request for an uncommitted change (HEAD on the left, your file on the right). */
export function workingDiff(repo: Repo, f: FileChange, pin = false): DiffRequest {
  const deleted = f.x === 'D' || f.y === 'D';
  const added = (f.x === 'A' && !f.orig) || !repo.status?.oid;
  return {
    repo: repo.root,
    path: f.path,
    orig: f.orig,
    left: added ? 'empty' : { ref: 'HEAD' },
    right: deleted ? 'empty' : 'working',
    pin,
  };
}
