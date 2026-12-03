// Worktrees: extra folders of the same repository, each with its own branch checked out.
// Lets the user look at or fix another branch without stashing or leaving the current work.
import { promises as fs } from 'fs';
import * as path from 'path';
import { App } from '../app';
import { Repo } from '../git/repo';
import { Fact, PickItem } from '../host';
import { t, tn } from '../i18n';

export interface Worktree {
  /** Absolute path, forward slashes as git prints it. */
  path: string;
  head: string;
  /** Short branch name; undefined when detached. */
  branch?: string;
  /** The folder the repository was created or cloned in; it cannot be removed. */
  main: boolean;
  locked: boolean;
  /** The folder is gone from the disk; only git's record is left. */
  prunable: boolean;
}

/** Parses `git worktree list --porcelain`. */
export function parseWorktrees(out: string): Worktree[] {
  const list: Worktree[] = [];
  let cur: Worktree | undefined;
  for (const line of out.split('\n')) {
    const [key, ...rest] = line.trim().split(' ');
    const value = rest.join(' ');
    if (key === 'worktree') {
      cur = { path: value, head: '', main: list.length === 0, locked: false, prunable: false };
      list.push(cur);
    } else if (!cur) continue;
    else if (key === 'HEAD') cur.head = value;
    else if (key === 'branch') cur.branch = value.replace(/^refs\/heads\//, '');
    else if (key === 'locked') cur.locked = true;
    else if (key === 'prunable') cur.prunable = true;
    else if (key === 'bare') list.pop();
  }
  return list;
}

export async function listWorktrees(repo: Repo): Promise<Worktree[]> {
  const res = await repo.read(['worktree', 'list', '--porcelain'], { quiet: true });
  return parseWorktrees(res.stdout);
}

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** A folder name next to the repository: "shop" + "feature/login" → "shop-feature-login". */
export function defaultFolder(repo: Repo, branch: string): string {
  return path.join(path.dirname(repo.root), `${path.basename(repo.root)}-${branch.replace(/^origin\//, '').replace(/[^\w.-]+/g, '-')}`);
}

/** The "Worktrees" list: open one, remove one, add a new one. */
export async function manageWorktrees(app: App, repo: Repo): Promise<void> {
  const list = await listWorktrees(repo);
  type Choice = { add: true } | { wt: Worktree };
  const items: PickItem<Choice>[] = [
    { label: t('Add a worktree…'), detail: t('A second folder of this repository with another branch — work on two branches at once, without stashing.'), icon: 'add', value: { add: true } },
    { label: t('Folders of this repository'), separator: true },
  ];
  for (const wt of list) {
    const here = same(wt.path, repo.root);
    items.push({
      label: wt.branch ?? t('detached at {0}', wt.head.slice(0, 8)),
      description: [here ? t('this window') : '', wt.main ? t('main folder') : '', wt.locked ? t('locked') : '', wt.prunable ? t('folder is missing') : ''].filter(Boolean).join('  •  '),
      detail: wt.path,
      icon: here ? 'check' : 'folder',
      value: { wt },
    });
  }
  const choice = await app.host.pick(items, { title: t('Worktrees — {0}', repo.name), placeholder: t('Choose a folder to open or remove it, or add a new one') });
  if (!choice) return;
  if ('add' in choice) return addWorktree(app, repo);
  const wt = choice.wt;
  if (wt.prunable) {
    await app.run(t('Cleaning up…'), repo, () => repo.mutate(['worktree', 'prune']));
    app.host.notify('info', app.label(repo) + t('The folder no longer exists, so its record was removed. The branch {0} is still there.', wt.branch ?? wt.head.slice(0, 8)));
    return;
  }
  if (same(wt.path, repo.root)) {
    app.host.notify('info', t('This is the folder you are working in right now.'));
    return;
  }
  const actions: PickItem<string>[] = [{ label: t('Open in a New Window'), icon: 'empty-window', value: 'open' }];
  if (!wt.main) actions.push({ label: t('Remove This Worktree…'), detail: t('Deletes the folder. The branch and its commits stay in the repository.'), icon: 'trash', value: 'remove' });
  const what = await app.host.pick(actions, { title: `${wt.branch ?? wt.head.slice(0, 8)}  ·  ${wt.path}` });
  if (what === 'open') app.host.openFolder(wt.path, true);
  else if (what === 'remove') await removeWorktree(app, repo, wt);
}

/** Creates a worktree for `ref` (asks which branch when not given). */
export async function addWorktree(app: App, repo: Repo, ref?: string): Promise<void> {
  const list = await listWorktrees(repo);
  const NEW = '\u0000new';
  if (!ref) {
    const busy = new Map(list.filter(w => w.branch).map(w => [w.branch!, w.path]));
    const items: PickItem<string>[] = [{ label: t('New branch…'), detail: t('Start a new branch from the current commit, in its own folder.'), icon: 'add', value: NEW }];
    const local = repo.refs.filter(r => r.kind === 'head' && !busy.has(r.name));
    const localNames = new Set(repo.refs.filter(r => r.kind === 'head').map(r => r.name));
    const remote = repo.refs.filter(r => r.kind === 'remote' && !r.name.endsWith('/HEAD') && !localNames.has(r.name.slice(r.name.indexOf('/') + 1)));
    if (local.length) items.push({ label: t('Local branches (on this computer)'), separator: true });
    for (const r of local) items.push({ label: r.name, icon: 'git-branch', value: r.name });
    if (remote.length) items.push({ label: t('Remote branches (on the server)'), separator: true });
    for (const r of remote) items.push({ label: r.name, icon: 'cloud', value: r.name });
    ref = await app.host.pick(items, { title: t('Add a worktree — {0}', repo.name), placeholder: t('Which branch should the new folder contain?') });
    if (!ref) return;
  }
  const isNew = ref === NEW;
  const found = isNew ? undefined : repo.findRef(ref);
  const remote = found?.kind === 'remote';
  // A remote branch gets a local branch of the same name that follows it.
  const local = isNew ? '' : remote ? ref.slice(ref.indexOf('/') + 1) : ref;
  const used = list.find(w => w.branch && w.branch === local);
  if (used) {
    app.host.notify('info', app.label(repo) + t('The branch {0} is already open in the folder {1}. A branch can be open in one folder at a time.', local, used.path), [{ label: t('Open in a New Window'), run: () => app.host.openFolder(used.path, true) }]);
    return;
  }
  const facts: Fact[] = [
    { kind: 'info', text: t('Both folders belong to one repository: a commit made in one is at once visible in the other. Nothing is downloaded again.') },
    { kind: 'ok', text: t('Your current folder, its branch and its uncommitted changes are not touched.') },
  ];
  const res = await app.preview({
    op: 'worktree',
    title: isNew ? t('New branch in its own folder') : t('Open {0} in its own folder', local),
    danger: 0,
    intro: t('A **worktree** is one more folder of the same repository with another branch in it. Use it to fix something urgent or to look at a colleague\'s branch without stashing or interrupting what you are doing here.'),
    facts,
    fields: [
      ...(isNew ? [{ id: 'name', type: 'text' as const, label: t('Branch name'), value: '', placeholder: t('for example: feature/login-page'), check: 'branch' as const, taken: repo.refs.filter(r => r.kind === 'head').map(r => r.name) }] : []),
      { id: 'folder', type: 'text', label: t('Folder'), value: isNew ? '' : defaultFolder(repo, local), check: isNew ? undefined : 'required', placeholder: defaultFolder(repo, '<name>'), hint: t('A new folder next to the repository. Leave the suggestion unless you need another place.') },
      { id: 'open', type: 'checkbox', label: t('Open the new folder in a new window'), value: true },
    ],
    command: isNew ? 'git worktree add -b <name> <folder>' : remote ? `git worktree add --track -b ${local} <folder> ${ref}` : `git worktree add <folder> ${local}`,
    undo: t('Worktrees… → choose the folder → Remove. The branch stays.'),
    confirm: t('Create Folder'),
    required: true,
  });
  if (!res) return;
  const name = isNew ? String(res.values.name).trim() : local;
  const folder = path.resolve(String(res.values.folder).trim() || defaultFolder(repo, name));
  const existing = await fs.readdir(folder).catch(() => undefined);
  if (existing?.length) {
    app.host.notify('warn', t('The folder {0} already exists and is not empty. Choose another place.', folder));
    return;
  }
  const args = isNew ? ['worktree', 'add', '-b', name, folder] : remote ? ['worktree', 'add', '--track', '-b', name, folder, ref] : ['worktree', 'add', folder, name];
  const ok = await app.run(t('Creating the folder for {0}…', name), repo, async () => {
    await repo.mutate(args);
    return true;
  });
  if (!ok) return;
  if (res.values.open) app.host.openFolder(folder, true);
  app.host.notify('info', app.label(repo) + t('The branch {0} is now in the folder {1}.', name, folder), res.values.open ? [] : [{ label: t('Open in a New Window'), run: () => app.host.openFolder(folder, true) }]);
}

export async function removeWorktree(app: App, repo: Repo, wt: Worktree): Promise<void> {
  const status = await app.git.run(wt.path, ['status', '--porcelain'], { ro: true, quiet: true }).then(
    r => r.stdout.split('\n').filter(Boolean),
    () => [] as string[],
  );
  const dirty = status.length;
  const label = wt.branch ?? wt.head.slice(0, 8);
  // Git wants the flag twice for a locked worktree: once is enough only for uncommitted changes.
  const force = wt.locked ? ['--force', '--force'] : dirty ? ['--force'] : [];
  const facts: Fact[] = [{ kind: 'ok', text: t('The branch **{0}** and all its commits stay in the repository. Only the folder is deleted.', label) }];
  if (dirty) facts.unshift({ kind: 'danger', text: tn(dirty, 'This folder has {n} uncommitted change. It will be deleted for good — commit it there first if you need it.|This folder has {n} uncommitted changes. They will be deleted for good — commit them there first if you need them.'), items: status.slice(0, 8).map(l => l.slice(3)) });
  if (wt.locked) facts.push({ kind: 'warn', text: t('This worktree is locked (someone protected it from removal). Removing it anyway.') });
  const res = await app.preview({
    op: 'worktreeRemove',
    title: t('Remove the worktree of {0}', label),
    danger: dirty ? 2 : 1,
    intro: t('Deletes the folder **{0}**. It is one of the folders of this repository; the repository itself and your current folder are not touched.', wt.path),
    facts,
    command: `git worktree remove ${force.map(f => f + ' ').join('')}${wt.path}`,
    undo: dirty ? undefined : t('Add the worktree again: the branch is still there.'),
    confirm: t('Remove Folder'),
    required: true,
  });
  if (!res) return;
  const ok = await app.run(t('Removing the folder…'), repo, async () => {
    await repo.mutate(['worktree', 'remove', ...force, wt.path]);
    return true;
  });
  if (ok) app.host.notify('info', app.label(repo) + t('The folder is removed. The branch {0} is still in the repository.', label));
}
