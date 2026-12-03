// The "Branches" popup, built on the host's quick pick.
import { runAction } from './actions';
import { App } from './app';
import { Repo } from './git/repo';
import { Ref } from './git/types';
import { PickItem } from './host';
import { t, tn } from './i18n';
import { headName } from './ops/branch';
import { opInfo } from './ops/catalog';
import { requestName, webRepo } from './ops/web';
import { WebRepo } from './weblinks';
import { stateName } from './ops/misc';

type Choice =
  | { kind: 'action'; id: string; repo?: number; ref?: string }
  | { kind: 'repo'; repo: Repo }
  | { kind: 'ref'; repo: Repo; ref: Ref }
  | { kind: 'common'; name: string }
  | { kind: 'tags'; repo: Repo };

const firstSentence = (s: string) => {
  const i = s.search(/[.!?](\s|$)/);
  return i < 0 ? s : s.slice(0, i + 1);
};

function track(ref: Ref): string {
  const parts: string[] = [];
  if (ref.gone) parts.push(t('server branch deleted'));
  if (ref.ahead) parts.push('↑' + ref.ahead);
  if (ref.behind) parts.push('↓' + ref.behind);
  if (ref.upstream && !ref.gone && !ref.ahead && !ref.behind) parts.push('✓');
  return parts.join(' ');
}

export function repoSummary(repo: Repo): string {
  const st = repo.status;
  if (!st) return '';
  const parts = [st.head ?? t('detached at {0}', (st.oid ?? '').slice(0, 8))];
  if (st.state !== 'none') parts.push(`(${stateName(st.state)})`);
  if (st.ahead) parts.push('↑' + st.ahead);
  if (st.behind) parts.push('↓' + st.behind);
  const n = st.files.length;
  if (n) parts.push('• ' + tn(n, '{n} change|{n} changes'));
  return parts.join(' ');
}

const sep = (label: string): PickItem<Choice> => ({ label, separator: true });

function refItems(repo: Repo): PickItem<Choice>[] {
  const items: PickItem<Choice>[] = [];
  const local = repo.refs.filter(r => r.kind === 'head');
  const remote = repo.refs.filter(r => r.kind === 'remote');
  const tags = repo.refs.filter(r => r.kind === 'tag');
  if (local.length) items.push(sep(t('Local branches (on this computer)')));
  local.sort((a, b) => (a.current ? -1 : b.current ? 1 : a.name.localeCompare(b.name)));
  for (const r of local) {
    items.push({
      label: r.name,
      description: (r.current ? t('current') + '  ' : '') + track(r) + (r.upstream ? `  → ${r.upstream}` : ''),
      icon: r.current ? 'check' : 'git-branch',
      value: { kind: 'ref', repo, ref: r },
    });
  }
  if (remote.length) items.push(sep(t('Remote branches (on the server)')));
  for (const r of remote) items.push({ label: r.name, icon: 'cloud', value: { kind: 'ref', repo, ref: r } });
  if (tags.length) {
    items.push(sep(t('Tags')));
    items.push({ label: tn(tags.length, 'Show {n} tag…|Show {n} tags…'), icon: 'tag', value: { kind: 'tags', repo } });
  }
  return items;
}

function repoActions(app: App, repo: Repo | undefined): PickItem<Choice>[] {
  const id = repo?.id;
  const all = !repo && app.multi ? ' ' + t('(all repositories)') : '';
  const items: PickItem<Choice>[] = [
    { label: t('Update Project') + all, detail: t('Get new commits from the server into your current branch.'), icon: 'repo-pull', value: { kind: 'action', id: 'update', repo: id } },
    { label: t('Push…') + all, detail: firstSentence(opInfo('push').what), icon: 'repo-push', value: { kind: 'action', id: 'push', repo: id } },
    { label: t('New Branch…'), detail: firstSentence(opInfo('newBranch').what), icon: 'add', value: { kind: 'action', id: 'newBranch', repo: id } },
    { label: t('Fetch') + all, detail: firstSentence(opInfo('fetch').what), icon: 'cloud-download', value: { kind: 'action', id: 'fetch', repo: id } },
  ];
  if (repo?.status && repo.status.state !== 'none') {
    const name = stateName(repo.status.state);
    items.unshift(
      { label: t('Continue {0}', name), detail: firstSentence(opInfo('continueOp').what), icon: 'debug-continue', value: { kind: 'action', id: 'continue', repo: id } },
      { label: t('Abort {0}', name), detail: firstSentence(opInfo('abort').what), icon: 'debug-stop', value: { kind: 'action', id: 'abort', repo: id } },
    );
  }
  return items;
}

/** Entry point: shows repositories (when several) or the branches of the only repository. */
export async function showBranches(app: App, repo?: Repo): Promise<void> {
  const repos = app.repos.repos;
  if (!repos.length) return void (await app.pickRepo(''));
  if (!repo && repos.length === 1) repo = repos[0];
  let choice: Choice | undefined;
  if (repo) {
    const items = [sep(t('Actions')), ...repoActions(app, repo), ...refItems(repo)];
    choice = await app.host.pick(items, { title: t('Branches — {0}', repo.name) + '  ·  ' + repoSummary(repo), placeholder: t('Type to search a branch or action. Enter — open its menu') });
  } else {
    const items: PickItem<Choice>[] = [sep(t('Actions')), ...repoActions(app, undefined)];
    // Branches that exist in more than one repository can be switched everywhere at once.
    const counts = new Map<string, number>();
    for (const r of repos) for (const ref of r.refs) if (ref.kind === 'head') counts.set(ref.name, (counts.get(ref.name) ?? 0) + 1);
    const common = [...counts].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (common.length) {
      items.push(sep(t('Common branches — checkout in all repositories at once')));
      for (const [name, n] of common) {
        const on = repos.filter(r => r.status?.head === name).length;
        items.push({ label: name, description: t('in {0} repositories', n) + (on ? '  •  ' + t('current in {0}', on) : ''), icon: 'git-branch', value: { kind: 'common', name } });
      }
    }
    items.push(sep(t('Repositories — open to see branches')));
    for (const r of repos) items.push({ label: r.name, description: repoSummary(r), icon: 'repo', value: { kind: 'repo', repo: r } });
    choice = await app.host.pick(items, { title: t('Branches — {0} repositories', repos.length), placeholder: t('Choose a repository, a common branch or an action') });
  }
  if (!choice) return;
  switch (choice.kind) {
    case 'action':
      return runAction(app, choice.id, { repo: choice.repo, ref: choice.ref });
    case 'repo':
      return showBranches(app, choice.repo);
    case 'common':
      return runAction(app, 'checkoutAll', { ref: choice.name });
    case 'tags': {
      const r = choice.repo;
      const tag = await app.host.pick(
        r.refs.filter(x => x.kind === 'tag').reverse().map(x => ({ label: x.name, description: x.hash.slice(0, 8), icon: 'tag', value: x })),
        { title: t('Tags — {0}', r.name), placeholder: t('Choose a tag') },
      );
      if (tag) return showRefMenu(app, r, tag);
      return;
    }
    case 'ref':
      return showRefMenu(app, choice.repo, choice.ref);
  }
}

export interface MenuEntry {
  id: string;
  label: string;
  icon: string;
  /** Operation id for the explanation. */
  op?: string;
  danger?: boolean;
  separatorBefore?: boolean;
}

/** Actions available for a branch or tag; shared by the popup and the Log's context menu. */
export function refMenu(repo: Repo, ref: Ref, server?: WebRepo): MenuEntry[] {
  const cur = headName(repo);
  const items: MenuEntry[] = [];
  if (ref.kind === 'tag') {
    items.push(
      { id: 'checkout', label: t('Checkout Tag (look at this version)'), icon: 'eye', op: 'checkoutRevision' },
      { id: 'newBranchFrom', label: t('New Branch from {0}…', ref.name), icon: 'add', op: 'newBranch' },
      { id: 'merge', label: t('Merge {0} into {1}', ref.name, cur), icon: 'git-merge', op: 'merge', separatorBefore: true },
      { id: 'compareWorking', label: t('Show Diff with My Files'), icon: 'diff', separatorBefore: true },
      { id: 'pushTag', label: t('Push Tag to Server'), icon: 'repo-push' },
      { id: 'deleteTag', label: t('Delete Tag'), icon: 'trash', danger: true, separatorBefore: true },
    );
    return items;
  }
  if (!ref.current) items.push({ id: 'checkout', label: ref.kind === 'remote' ? t('Checkout (start working on it)') : t('Checkout'), icon: 'arrow-swap', op: 'checkout' });
  items.push({ id: 'newBranchFrom', label: t('New Branch from {0}…', ref.name), icon: 'add', op: 'newBranch' });
  if (!ref.current) {
    // A branch you are not on can be brought up to date too: it moves forward to the server's commits, the files stay.
    const canUpdate = ref.kind === 'head' && !!ref.upstream && !ref.gone;
    if (canUpdate) items.push({ id: 'updateBranch', label: t('Update'), icon: 'repo-pull', op: 'updateBranch', separatorBefore: true });
    items.push(
      { id: 'merge', label: t('Merge {0} into {1}', ref.name, cur), icon: 'git-merge', op: 'merge', separatorBefore: !canUpdate },
      { id: 'rebase', label: t('Rebase {0} onto {1}', cur, ref.name), icon: 'git-pull-request', op: 'rebase' },
      { id: 'compareLog', label: t('Show Commits That {0} Lacks', cur), icon: 'git-compare', separatorBefore: true },
      { id: 'compareWorking', label: t('Show Diff with My Files'), icon: 'diff' },
    );
  } else {
    items.push(
      { id: 'update', label: t('Update'), icon: 'repo-pull', op: 'updateMerge', separatorBefore: true },
      { id: 'push', label: t('Push…'), icon: 'repo-push', op: 'push' },
    );
  }
  items.push({ id: 'showLog', label: t('Show in Log'), icon: 'history', separatorBefore: !ref.current });
  if (!ref.current) items.push({ id: 'addWorktree', label: t('Open in Its Own Folder (Worktree)…'), icon: 'folder-opened', separatorBefore: true });
  // Pages on the server of THIS repository (it may differ from the other repositories of the workspace).
  if (server && (ref.kind === 'remote' || (ref.upstream && !ref.gone))) {
    items.push(
      { id: 'openOnServer', label: t('Open on {0}', server.name), icon: 'link-external', separatorBefore: true },
      { id: 'createPullRequest', label: t('Create {0}…', requestName(server)), icon: 'git-pull-request-create' },
    );
  }
  if (ref.kind === 'head') items.push({ id: 'renameBranch', label: t('Rename…'), icon: 'edit', op: 'renameBranch', separatorBefore: true });
  if (!ref.current) items.push({ id: 'deleteBranch', label: ref.kind === 'remote' ? t('Delete on Server…') : t('Delete…'), icon: 'trash', op: 'deleteBranch', danger: true, separatorBefore: ref.kind !== 'head' });
  return items;
}

async function showRefMenu(app: App, repo: Repo, ref: Ref): Promise<void> {
  const entries = refMenu(repo, ref, await webRepo(app, repo).catch(() => undefined));
  const items: PickItem<string>[] = [];
  for (const e of entries) {
    if (e.separatorBefore) items.push({ label: '', separator: true });
    items.push({ label: e.label, detail: e.op ? firstSentence(opInfo(e.op).what) : undefined, icon: e.icon, value: e.id });
  }
  items.push({ label: '', separator: true }, { label: t('← Back to Branches'), icon: 'arrow-left', value: '__back' });
  const id = await app.host.pick(items, { title: `${ref.name}  ·  ${repo.name}`, placeholder: t('What do you want to do with {0}? Each action explains itself.', ref.name) });
  if (!id) return;
  if (id === '__back') return showBranches(app, app.multi ? undefined : repo);
  await runAction(app, id, { repo: repo.id, ref: ref.name });
}
