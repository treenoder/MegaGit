// The Commit view: changed files with tick boxes, conflicts, stashes, commit message.
import type { Hunk } from '../core/git/hunks';
import { FileChange, Stash } from '../core/git/types';
import { t, tn } from '../core/i18n';
import type { CommitInit, RepoState } from '../core/views/commit';
import { action, call, callInit, getState, on, setState } from './rpc';
import { MenuItem, VList, button, clear, h, icon, menuBelow, rich, setOps, showMenu, statusClass, statusTitle } from './ui';

type Group = 'conflict' | 'changes' | 'untracked';
type Tick = 'on' | 'off' | 'partial';

interface Row {
  type: 'repo' | 'group' | 'dir' | 'file' | 'hunk' | 'hline' | 'more' | 'stashes' | 'stash' | 'clean' | 'loading';
  repo: RepoState;
  key: string;
  depth: number;
  label: string;
  group?: Group;
  files?: FileChange[];
  file?: FileChange;
  dir?: string;
  stash?: Stash;
  count?: number;
  /** Partial commit: a block of changes inside a file, or one of its lines. */
  hunk?: Hunk;
  sign?: '+' | '-' | '…';
}

const ROW = 24;
let states: RepoState[] = [];
let rows: Row[] = [];
let viewMode: 'tree' | 'list' = 'tree';
let messages: string[] = [];
const collapsed = new Set<string>(getState<string[]>('collapsed', []));
const stashCache = new Map<number, Stash[]>();
const selected = new Set<string>();
let focus = -1;
let anchor = -1;

let list: VList;
let banners: HTMLElement;
/** A thin running line under the toolbar while Git is reading repositories. */
let loadbar: HTMLElement;
let welcomeBox: HTMLElement;
/** The tutorial is running: the repositories shown are its practice project. */
let sandbox = false;
let message: HTMLTextAreaElement;
let amend: HTMLInputElement;
let aiBtn: HTMLButtonElement;
let commitBtn: HTMLButtonElement;
let pushBtn: HTMLButtonElement;
let summary: HTMLElement;
let toolbar: HTMLElement;
let busy = false;
const options = { noVerify: false, signoff: false };

const multi = () => states.length > 1;
const fileKey = (r: RepoState, f: FileChange) => `${r.info.id}|${f.path}`;

// Partial commit: a modified file can be opened to tick separate blocks of its changes.
/** Lines of a block shown before "…and N more". */
const HUNK_LINES = 6;
const openFiles = new Set<string>();
const hunkCache = new Map<string, Hunk[]>();
const canSplit = (f: FileChange) => f.kind === 'tracked' && !f.orig && (f.x === 'M' || f.y === 'M');

async function loadHunks(repo: RepoState, f: FileChange): Promise<void> {
  const key = fileKey(repo, f);
  const hunks = await call<Hunk[]>('hunks', { repo: repo.info.id, path: f.path });
  if (!openFiles.has(key)) return;
  const same = JSON.stringify(hunkCache.get(key)) === JSON.stringify(hunks);
  hunkCache.set(key, hunks);
  if (!same) refresh();
}

function toggleFileOpen(repo: RepoState, f: FileChange): void {
  const key = fileKey(repo, f);
  if (openFiles.delete(key)) {
    hunkCache.delete(key);
    refresh();
  } else {
    openFiles.add(key);
    void loadHunks(repo, f);
  }
}

async function toggleHunk(repo: RepoState, f: FileChange, hunk: Hunk): Promise<void> {
  const key = fileKey(repo, f);
  const before = { staged: hunk.staged, range: hunk.range };
  hunk.staged = !hunk.staged; // the tick appears at once
  refresh();
  const hunks = await call<Hunk[]>('toggleHunk', { repo: repo.info.id, path: f.path, hunk: before });
  if (openFiles.has(key)) hunkCache.set(key, hunks);
  refresh();
}

function addHunks(out: Row[], repo: RepoState, f: FileChange, depth: number, group: Group): void {
  const key = fileKey(repo, f);
  if (!openFiles.has(key)) return;
  const hunks = hunkCache.get(key) ?? [];
  hunks.forEach((hunk, n) => {
    out.push({ type: 'hunk', repo, key: `${key}#${n}`, depth: depth + 1, label: '', group, file: f, hunk });
    const lines: ['+' | '-', string][] = [...hunk.removed.map(l => ['-', l] as ['-', string]), ...hunk.added.map(l => ['+', l] as ['+', string])];
    const total = hunk.removedCount + hunk.addedCount;
    const shown = total > HUNK_LINES + 1 ? lines.slice(0, HUNK_LINES) : lines;
    shown.forEach(([sign, text], k) => out.push({ type: 'hline', repo, key: `${key}#${n}.${k}`, depth: depth + 2, label: text, group, file: f, hunk, sign }));
    if (total > shown.length) out.push({ type: 'hline', repo, key: `${key}#${n}.more`, depth: depth + 2, label: tn(total - shown.length, '…and {n} more line|…and {n} more lines'), group, file: f, hunk, sign: '…' });
  });
}

function tickOf(f: FileChange): Tick {
  if (f.kind !== 'tracked') return 'off';
  if (f.x === '.') return 'off';
  return f.y === '.' ? 'on' : 'partial';
}

function tickOfMany(files: FileChange[]): Tick {
  let on = 0;
  let off = 0;
  for (const f of files) {
    const s = tickOf(f);
    if (s === 'on') on++;
    else if (s === 'off') off++;
    else return 'partial';
    if (on && off) return 'partial';
  }
  return on && !off ? 'on' : 'off';
}

function letter(f: FileChange): string {
  if (f.kind === 'conflict') return '!';
  if (f.kind === 'untracked') return '?';
  const s = f.x !== '.' ? f.x : f.y;
  return s === '.' ? 'M' : s;
}

// ------------------------------------------------------------------ rows model

function addTree(out: Row[], repo: RepoState, group: Group, files: FileChange[], base: string, depth: number, prefix: string): void {
  const dirs = new Map<string, FileChange[]>();
  const leaves: FileChange[] = [];
  for (const f of files) {
    const rest = f.path.slice(base.length);
    const slash = rest.indexOf('/');
    if (slash > 0 && slash < rest.length - 1) {
      const d = rest.slice(0, slash);
      const arr = dirs.get(d);
      if (arr) arr.push(f);
      else dirs.set(d, [f]);
    } else leaves.push(f);
  }
  for (const [name, list0] of [...dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
    // Compact chains of single folders: a/b/c shown as one row.
    let label = name;
    let full = base + name + '/';
    for (;;) {
      const next = new Set<string>();
      let direct = false;
      for (const f of list0) {
        const rest = f.path.slice(full.length);
        const slash = rest.indexOf('/');
        if (slash > 0 && slash < rest.length - 1) next.add(rest.slice(0, slash));
        else direct = true;
        if (direct || next.size > 1) break;
      }
      if (direct || next.size !== 1) break;
      const only = [...next][0];
      label += '/' + only;
      full += only + '/';
    }
    const key = `${prefix}/${full}`;
    out.push({ type: 'dir', repo, key, depth, label, group, files: list0, dir: full });
    if (!collapsed.has(key)) addTree(out, repo, group, list0, full, depth + 1, prefix);
  }
  for (const f of leaves.sort((a, b) => a.path.localeCompare(b.path))) {
    out.push({ type: 'file', repo, key: fileKey(repo, f), depth, label: f.path.slice(base.length), group, file: f, dir: '' });
    addHunks(out, repo, f, depth, group);
  }
}

function buildRows(): void {
  const out: Row[] = [];
  for (const repo of states) {
    const st = repo.status;
    const id = repo.info.id;
    const files = st?.files ?? [];
    const repoKey = `r${id}`;
    out.push({ type: 'repo', repo, key: repoKey, depth: 0, label: repo.info.name, files: files.filter(f => f.kind !== 'conflict'), count: files.length });
    if (collapsed.has(repoKey)) continue;
    const groups: [Group, string, FileChange[]][] = [
      ['conflict', t('Conflicts'), files.filter(f => f.kind === 'conflict')],
      ['changes', t('Changes'), files.filter(f => f.kind === 'tracked')],
      ['untracked', t('Unversioned Files'), files.filter(f => f.kind === 'untracked')],
    ];
    // Not read yet is not the same as "no changes": say which one it is.
    if (!st) out.push({ type: 'loading', repo, key: repoKey + '/loading', depth: 1, label: '' });
    else if (!files.length) out.push({ type: 'clean', repo, key: repoKey + '/clean', depth: 1, label: '' });
    for (const [group, label, list0] of groups) {
      if (!list0.length) continue;
      const gKey = `${repoKey}/${group}`;
      out.push({ type: 'group', repo, key: gKey, depth: 1, label, group, files: list0, count: list0.length });
      if (collapsed.has(gKey)) continue;
      if (viewMode === 'tree') addTree(out, repo, group, list0, '', 2, gKey);
      else {
        for (const f of [...list0].sort((a, b) => a.path.localeCompare(b.path))) {
          const slash = f.path.lastIndexOf('/', f.path.length - 2);
          out.push({ type: 'file', repo, key: fileKey(repo, f), depth: 2, label: f.path.slice(slash + 1), group, file: f, dir: slash < 0 ? '' : f.path.slice(0, slash) });
          addHunks(out, repo, f, 2, group);
        }
      }
    }
    if (st?.truncated) out.push({ type: 'more', repo, key: repoKey + '/more', depth: 1, label: '', count: st.truncated });
    if (st?.stashes) {
      const sKey = `${repoKey}/stashes`;
      out.push({ type: 'stashes', repo, key: sKey, depth: 1, label: t('Shelf (stashes)'), count: st.stashes });
      if (!collapsed.has(sKey) && expandedStashes.has(id)) {
        for (const s of stashCache.get(id) ?? []) out.push({ type: 'stash', repo, key: `${sKey}/${s.index}`, depth: 2, label: s.message, stash: s });
      }
    }
  }
  rows = out;
}

const expandedStashes = new Set<number>();

function refresh(): void {
  buildRows();
  if (focus >= rows.length) focus = rows.length - 1;
  list.setCount(rows.length);
  const reading = states.filter(r => r.busy).length;
  loadbar.classList.toggle('on', reading > 0);
  loadbar.title = reading ? tn(reading, 'Git is reading {n} repository…|Git is reading {n} repositories…') : '';
  renderBanners();
  updateSummary();
  renderToolbar();
}

// ------------------------------------------------------------------ actions

async function toggle(repo: RepoState, files: FileChange[], on: boolean): Promise<void> {
  const targets = files.filter(f => f.kind !== 'conflict' && (on ? tickOf(f) !== 'on' : tickOf(f) !== 'off'));
  if (!targets.length) return;
  // Optimistic update so the tick appears instantly.
  for (const f of targets) {
    if (on) {
      f.x = f.kind === 'untracked' ? 'A' : f.y !== '.' ? f.y : f.x;
      f.y = '.';
      f.kind = 'tracked';
    } else {
      f.y = f.x === 'A' ? '?' : f.x;
      if (f.x === 'A') f.kind = 'untracked';
      f.x = '.';
    }
  }
  refresh();
  const paths = targets.flatMap(f => (f.orig && !on ? [f.path, f.orig] : [f.path]));
  await call('toggle', { repo: repo.info.id, paths, on });
}

function selectedFiles(repo: RepoState): FileChange[] {
  return (repo.status?.files ?? []).filter(f => selected.has(fileKey(repo, f)));
}

function openDiff(row: Row, pin: boolean): void {
  if (row.file) void call('diff', { repo: row.repo.info.id, file: row.file, pin });
}

function fileMenu(x: number, y: number, row: Row): void {
  const repo = row.repo;
  const id = repo.info.id;
  let files = selectedFiles(repo);
  if (row.file && !files.includes(row.file)) files = [row.file];
  if (row.type === 'dir' || row.type === 'group') files = row.files ?? [];
  if (!files.length) return;
  const one = files.length === 1 ? files[0] : undefined;
  const ctx = { repo: id, files };
  const conflicts = files.filter(f => f.kind === 'conflict');
  const items: MenuItem[] = [];
  if (conflicts.length) {
    const s = repo.sides;
    if (one) items.push({ label: t('Resolve in Merge Editor'), icon: 'git-merge', op: 'resolve', run: () => action('openMerge', ctx) });
    items.push(
      { label: t('Accept Version from "{0}"', s.ours), icon: 'arrow-left', hint: t('Accept Version from "{0}"', s.ours) + '\n' + t('Keeps this side for the whole file and discards the other side\'s changes in it.'), run: () => action('acceptOurs', { repo: id, files: conflicts }) },
      { label: t('Accept Version from "{0}"', s.theirs), icon: 'arrow-right', hint: t('Accept Version from "{0}"', s.theirs) + '\n' + t('Keeps this side for the whole file and discards the other side\'s changes in it.'), run: () => action('acceptTheirs', { repo: id, files: conflicts }) },
      { label: t('Resolve with Agent'), icon: 'sparkle', hint: t('Resolve with Agent') + '\n' + t('Puts a request to resolve these files into the chat of your IDE\'s AI agent. You send it and check the result.'), run: () => action('agentResolve', { repo: id, files: conflicts }) },
      { label: t('Mark as Resolved'), icon: 'check', hint: t('Mark as Resolved') + '\n' + t('Use after you fixed the file by hand and removed the <<<<<<< ======= >>>>>>> markers.'), run: () => action('markResolved', { repo: id, files: conflicts }) },
      { separator: true },
    );
  }
  if (one && one.kind !== 'conflict') items.push({ label: one.kind === 'untracked' ? t('Open File') : t('Show Diff'), icon: 'diff', run: () => call('diff', { repo: id, file: one, pin: true }) });
  if (!one && files.some(f => f.kind === 'tracked')) items.push({ label: t('Show Diff of All'), icon: 'diff-multiple', run: () => call('diffAll', ctx) });
  if (one && one.kind !== 'untracked' && one.y !== 'D' && one.x !== 'D') items.push({ label: t('Open File'), icon: 'go-to-file', run: () => call('open', { repo: id, path: one.path }) });
  const tick = tickOfMany(files.filter(f => f.kind !== 'conflict'));
  items.push(
    { separator: true },
    { label: tick === 'on' ? t('Exclude from Commit') : t('Include in Commit'), icon: tick === 'on' ? 'remove' : 'add', op: 'stage', run: () => toggle(repo, files, tick !== 'on') },
    { label: t('Rollback…'), icon: 'discard', op: 'rollback', danger: true, run: () => action('rollback', ctx) },
    { label: t('Stash These Files…'), icon: 'archive', op: 'stash', run: () => action('stashFiles', ctx) },
  );
  const untracked = files.filter(f => f.kind === 'untracked');
  // A folder is ignored as a folder; files one by one, by name, by extension or with their folder.
  const ignorable = files.filter(f => f.kind !== 'conflict');
  if (ignorable.length || untracked.length) items.push({ separator: true });
  if (ignorable.length) items.push({ label: t('Add to .gitignore…'), icon: 'eye-closed', op: 'ignore', run: () => action('ignore', { repo: id, files: ignorable, dir: row.type === 'dir' ? row.dir : undefined }) });
  if (untracked.length) {
    items.push({ label: t('Delete'), icon: 'trash', danger: true, hint: t('Delete') + '\n' + t('Moves the files to the Recycle Bin.'), run: () => action('delete', { repo: id, files: untracked }) });
  }
  items.push({ separator: true });
  if (one && one.kind !== 'untracked') items.push({ label: t('Show History'), icon: 'history', op: 'history', run: () => action('history', { repo: id, files: [one] }) });
  items.push({ label: t('Copy Path'), icon: 'copy', run: () => action('copyPath', ctx) });
  showMenu(x, y, items);
}

function repoMenu(anchorEl: HTMLElement, repo: RepoState): void {
  const id = repo.info.id;
  const run = (a: string) => () => action(a, { repo: id });
  menuBelow(anchorEl, [
    { label: t('Update'), icon: 'repo-pull', op: 'updateMerge', run: run('update') },
    { label: t('Push…'), icon: 'repo-push', op: 'push', run: run('push') },
    { label: t('Fetch'), icon: 'cloud-download', op: 'fetch', run: run('fetch') },
    { separator: true },
    { label: t('Branches…'), icon: 'git-branch', run: () => call('command', { id: 'megagit.branches', args: [id] }), hint: t('Branches…') + '\n' + t('Switch, create, merge, rebase and delete branches.') },
    { label: t('New Branch…'), icon: 'add', op: 'newBranch', run: run('newBranch') },
    { separator: true },
    { label: t('Stash Changes…'), icon: 'archive', op: 'stash', run: run('stash') },
    { label: t('Unstash…'), icon: 'archive', op: 'unstash', run: run('unstash') },
    { separator: true },
    { label: t('Undo Last Commit…'), icon: 'debug-step-back', op: 'undoCommit', run: run('undoCommit') },
    { label: t('Recover Earlier State…'), icon: 'history', op: 'recover', run: run('recover') },
    { separator: true },
    { label: t('Show Log'), icon: 'git-commit', run: () => action('showLog') },
    { label: t('Worktrees…'), icon: 'folder-library', run: run('worktrees'), hint: t('Worktrees…') + '\n' + t('Extra folders of this repository, each with its own branch: work on two branches at once without stashing.') },
    { label: t('Servers (Remotes)…'), icon: 'cloud', run: run('remotes'), hint: t('Servers (Remotes)…') + '\n' + t('Addresses of the copies of this repository on a server (GitHub, GitLab…).') },
  ]);
}

function stashMenu(x: number, y: number, row: Row): void {
  const ctx = { repo: row.repo.info.id, index: row.stash!.index };
  showMenu(x, y, [
    { label: t('Pop (bring back and remove from shelf)'), icon: 'arrow-up', op: 'unstash', run: () => action('stashPop', ctx) },
    { label: t('Apply (bring back, keep on shelf)'), icon: 'copy', op: 'unstash', run: () => action('stashApply', ctx) },
    { label: t('View Changes'), icon: 'diff', run: () => action('stashShow', ctx) },
    { separator: true },
    { label: t('Delete'), icon: 'trash', danger: true, run: () => action('stashDrop', ctx) },
  ]);
}

async function toggleStashes(repo: RepoState): Promise<void> {
  const id = repo.info.id;
  if (expandedStashes.has(id)) expandedStashes.delete(id);
  else {
    expandedStashes.add(id);
    stashCache.set(id, await call<Stash[]>('stashes', { repo: id }));
  }
  refresh();
}

// ------------------------------------------------------------------ row rendering

function checkbox(state: Tick, label: string, onchange: (on: boolean) => void): HTMLElement {
  const cb = h('span', { class: 'cb cb-' + state, role: 'checkbox', 'aria-checked': state === 'on' ? 'true' : state === 'partial' ? 'mixed' : 'false', 'aria-label': label, 'data-op': 'stage', 'data-tip-title': state === 'on' ? t('Will be committed — click to exclude') : t('Not in the commit — click to include') }, state === 'on' ? icon('check') : state === 'partial' ? icon('dash') : null);
  cb.addEventListener('click', e => {
    e.stopPropagation();
    onchange(state !== 'on');
  });
  cb.addEventListener('dblclick', e => e.stopPropagation());
  return cb;
}

function twist(row: Row): HTMLElement {
  const el = icon(collapsed.has(row.key) ? 'chevron-right' : 'chevron-down', 'twist');
  return el;
}

/** The arrow of a modified file: opens its blocks of changes for a partial commit. */
function fileTwist(repo: RepoState, f: FileChange): HTMLElement {
  const open = openFiles.has(fileKey(repo, f));
  const el = icon(open ? 'chevron-down' : 'chevron-right', 'twist twist-file');
  el.dataset.tip = t('Commit a part of the file\nShows the changes of this file block by block, each with its own tick box.');
  el.setAttribute('role', 'button');
  el.addEventListener('click', e => {
    e.stopPropagation();
    toggleFileOpen(repo, f);
  });
  el.addEventListener('dblclick', e => e.stopPropagation());
  return el;
}

function rowAction(ic: string, tip: string, run: (e: MouseEvent) => void, op?: string): HTMLElement {
  const b = h('span', { class: 'row-act', role: 'button', 'data-op': op, 'data-tip': op ? undefined : tip, 'aria-label': tip.split('\n')[0] }, icon(ic));
  b.addEventListener('click', e => {
    e.stopPropagation();
    run(e);
  });
  b.addEventListener('dblclick', e => e.stopPropagation());
  return b;
}

function renderRow(i: number): HTMLElement {
  const row = rows[i];
  const repo = row.repo;
  const st = repo.status;
  const el = h('div', { class: `row r-${row.type}` + (i === focus ? ' focus' : '') });
  el.style.paddingLeft = 4 + row.depth * 14 + 'px';
  switch (row.type) {
    case 'repo': {
      const branch = !st ? '…' : st.head ?? (st.oid ? st.oid.slice(0, 8) : t('no commits yet'));
      const branchTip = st?.head
        ? t('Current branch: {0}', st.head) + '\n' + (st.upstream ? t('Connected to {0} on the server.', st.upstream) : t('Not on the server yet: the first Push will publish it.')) + ' ' + t('Click to switch or manage branches.')
        : t('Not on a branch (detached HEAD)\nYou are looking at a specific commit. Click to checkout a branch.');
      el.append(
        twist(row),
        row.files?.length ? checkbox(tickOfMany(row.files), row.label, on => toggle(repo, row.files!, on)) : h('span', { class: 'cb-space' }),
        icon(repo.info.kind === 'root' ? 'repo' : 'repo-forked', 'rc' + (repo.info.color % 8)),
        h('span', { class: 'r-name', title: repo.info.root }, row.label),
        h('span', { class: 'branch-chip' + (st?.detached ? ' detached' : ''), 'data-tip': branchTip, role: 'button', onclick: (e: Event) => { e.stopPropagation(); void call('command', { id: 'megagit.branches', args: [repo.info.id] }); } }, icon('git-branch'), branch),
      );
      if (repo.busy)
        el.append(
          h(
            'span',
            {
              class: 'busy',
              'data-tip': repo.stale
                ? t('Updating…\nThese changes are remembered from your last session. Git is reading the repository again; the list corrects itself in a moment.')
                : t('Updating…\nGit is reading this repository. The list corrects itself in a moment.'),
            },
            icon('loading', 'spin'),
          ),
        );
      if (st?.ahead) el.append(h('span', { class: 'sync ahead', 'data-tip': tn(st.ahead, '{n} commit to push\nIt exists only on this computer. Press Push to upload it.|{n} commits to push\nThey exist only on this computer. Press Push to upload them.') }, '↑' + st.ahead));
      if (st?.behind) el.append(h('span', { class: 'sync behind', 'data-tip': tn(st.behind, '{n} new commit on the server\nPress Update to get it.|{n} new commits on the server\nPress Update to get them.') }, '↓' + st.behind));
      el.append(h('span', { class: 'spacer' }), h('span', { class: 'count' }, row.count ? String(row.count) : ''), rowAction('ellipsis', t('Repository actions'), e => repoMenu(e.currentTarget as HTMLElement, repo)));
      break;
    }
    case 'group': {
      const tips: Record<Group, string> = {
        conflict: t('Conflicts\nFiles changed on both sides. Git cannot merge them automatically: open each one and decide what the result should be.'),
        changes: t('Changes\nFiles you edited, added or deleted since the last commit. Tick the ones that should go into the next commit.'),
        untracked: t('Unversioned Files\nNew files Git does not track yet. Tick them to add to the next commit, or add them to .gitignore if they should never be committed.'),
      };
      el.dataset.tip = tips[row.group!];
      el.append(twist(row), row.group === 'conflict' ? icon('warning', 'st-conflict') : checkbox(tickOfMany(row.files!), row.label, on => toggle(repo, row.files!, on)), h('span', { class: 'g-name' }, row.label), h('span', { class: 'count' }, String(row.count)));
      el.append(h('span', { class: 'spacer' }));
      if (row.group === 'changes') {
        el.append(rowAction('diff-multiple', t('Show Diff of All') + '\n' + t('Opens all changed files in one scrollable diff.'), () => call('diffAll', { repo: repo.info.id, files: row.files })));
        el.append(rowAction('discard', '', () => action('rollback', { repo: repo.info.id, files: row.files }), 'rollback'));
      }
      break;
    }
    case 'dir':
      el.append(twist(row), row.group === 'conflict' ? h('span', { class: 'cb-space' }) : checkbox(tickOfMany(row.files!), row.label, on => toggle(repo, row.files!, on)), icon('folder'), h('span', { class: 'f-name' }, row.label));
      break;
    case 'file': {
      const f = row.file!;
      const l = letter(f);
      if (selected.has(row.key)) el.classList.add('sel');
      el.title = f.orig ? `${f.orig} → ${f.path}` : f.path;
      el.append(
        canSplit(f) ? fileTwist(repo, f) : h('span', { class: 'twist' }),
        f.kind === 'conflict' ? icon('warning', 'st-conflict') : checkbox(tickOf(f), f.path, on => toggle(repo, selected.has(row.key) && selected.size > 1 ? selectedFiles(repo) : [f], on)),
        h('span', { class: 'st ' + statusClass(l), 'data-tip': statusTitle(l) + (tickOf(f) === 'partial' ? '\n' + t('Partly ticked: only a part of the changes in this file goes into the commit. Open the file with the arrow on the left to see which blocks are ticked.') : '') }, l === '?' ? 'U' : l === '!' ? 'C' : l),
        h('span', { class: 'f-name ' + statusClass(l) + (f.x === 'D' || f.y === 'D' ? ' gone' : '') }, row.label.replace(/\/$/, '')),
        h('span', { class: 'f-dir' }, row.dir ?? ''),
        h('span', { class: 'spacer' }),
      );
      if (f.kind === 'conflict') {
        el.append(h('button', { class: 'btn mini', 'data-op': 'resolve', onclick: (e: Event) => { e.stopPropagation(); void action('openMerge', { repo: repo.info.id, files: [f] }); } }, t('Resolve')));
        el.append(rowAction('ellipsis', t('More ways to resolve'), e => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); fileMenu(r.left, r.bottom, row); }));
      } else {
        el.append(rowAction('discard', '', () => action('rollback', { repo: repo.info.id, files: [f] }), 'rollback'));
      }
      break;
    }
    case 'hunk': {
      const hk = row.hunk!;
      el.dataset.tip = t('A block of changes\nTick it to put only this part of the file into the commit. Click to see it in the diff.');
      el.append(
        h('span', { class: 'twist' }),
        checkbox(hk.staged ? 'on' : 'off', t('Line {0}', hk.line), () => void toggleHunk(repo, row.file!, hk)),
        h('span', { class: 'hk-title' }, t('Line {0}', hk.line)),
        h('span', { class: 'hk-add' }, hk.addedCount ? '+' + hk.addedCount : ''),
        h('span', { class: 'hk-del' }, hk.removedCount ? '−' + hk.removedCount : ''),
      );
      break;
    }
    case 'hline':
      el.classList.add(row.sign === '+' ? 'hl-add' : row.sign === '-' ? 'hl-del' : 'hl-more');
      el.title = row.sign === '…' ? '' : row.label;
      el.append(h('span', { class: 'hl-sign' }, row.sign === '-' ? '−' : row.sign === '+' ? '+' : ''), h('span', { class: 'hl-text' }, row.label.replace(/\t/g, '  ') || ' '));
      break;
    case 'loading':
      if (repo.busy) el.append(icon('loading', 'spin dim'), h('span', { class: 'dim' }, t('Reading changes…')));
      else el.append(icon('warning', 'dim'), h('span', { class: 'dim' }, t('Git did not answer for this repository. Press Refresh to try again.')));
      break;
    case 'clean':
      el.append(icon('pass', 'dim'), h('span', { class: 'dim' }, t('No changes — everything is committed')));
      break;
    case 'more':
      el.append(icon('info', 'dim'), h('span', { class: 'dim' }, tn(row.count!, '…and {n} more file (too many to show)|…and {n} more files (too many to show)')));
      break;
    case 'stashes':
      el.dataset.tip = t('Shelf (stashes)\nChanges you put away for later with "Stash". Click to see them.');
      el.append(icon(expandedStashes.has(repo.info.id) ? 'chevron-down' : 'chevron-right', 'twist'), icon('archive'), h('span', { class: 'g-name' }, row.label), h('span', { class: 'count' }, String(row.count)));
      break;
    case 'stash':
      el.title = row.label;
      el.append(h('span', { class: 'twist' }), icon('archive', 'dim'), h('span', { class: 'f-name' }, row.label), h('span', { class: 'spacer' }), rowAction('arrow-up', '', () => action('stashPop', { repo: repo.info.id, index: row.stash!.index }), 'unstash'));
      break;
  }
  return el;
}

function activate(i: number, e: MouseEvent | KeyboardEvent, dbl = false): void {
  const row = rows[i];
  if (!row) return;
  const oldFocus = focus;
  focus = i;
  if (row.type === 'file') {
    const range = e.shiftKey && anchor >= 0;
    const tog = e.ctrlKey || e.metaKey;
    if (range) {
      selected.clear();
      for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) if (rows[k].type === 'file') selected.add(rows[k].key);
    } else if (tog) {
      if (selected.has(row.key)) selected.delete(row.key);
      else selected.add(row.key);
      anchor = i;
    } else {
      selected.clear();
      selected.add(row.key);
      anchor = i;
      openDiff(row, dbl);
    }
    list.refresh();
    return;
  }
  if (row.type === 'hunk' || row.type === 'hline') openDiff(row, dbl);
  else if (row.type === 'stashes') void toggleStashes(row.repo);
  else if (row.type === 'stash') void action('stashShow', { repo: row.repo.info.id, index: row.stash!.index });
  else if (row.type === 'repo' || row.type === 'group' || row.type === 'dir') {
    if (collapsed.has(row.key)) collapsed.delete(row.key);
    else collapsed.add(row.key);
    setState('collapsed', [...collapsed]);
    refresh();
    return;
  }
  list.refreshRow(oldFocus);
  list.refreshRow(i);
}

// ------------------------------------------------------------------ banners, toolbar, commit box

function renderBanners(): void {
  clear(banners);
  if (sandbox) {
    banners.append(
      h(
        'div',
        { class: 'banner tut' },
        h('div', { class: 'banner-title' }, icon('mortar-board'), h('b', null, t('Tutorial sandbox'))),
        h('div', { class: 'banner-text' }, t('This is the practice project of the tutorial. Your own repositories are hidden and untouched until you exit.')),
        h(
          'div',
          { class: 'banner-actions' },
          button({ label: t('Back to Tutorial'), icon: 'mortar-board', cls: 'primary', onclick: () => call('command', { id: 'megagit.tutorial' }) }),
          button({ label: t('Exit Tutorial'), icon: 'sign-out', tip: t('Exit the tutorial\nDeletes the practice project and shows your own repositories again. Your progress is kept.'), onclick: () => call('command', { id: 'megagit.tutorialExit' }) }),
        ),
      ),
    );
  }
  for (const repo of states) {
    const st = repo.status;
    if (!st || st.state === 'none') continue;
    const id = repo.info.id;
    const conflicts = st.files.filter(f => f.kind === 'conflict').length;
    const names: Record<string, string> = { merge: t('Merge'), rebase: t('Rebase'), 'cherry-pick': t('Cherry-pick'), revert: t('Revert'), bisect: t('Bisect') };
    const name = names[st.state];
    let what = '';
    const s = st.stateInfo;
    if (st.state === 'merge') what = t('merging **{0}** into **{1}**', s.theirs ?? '?', s.ours ?? '?');
    else if (st.state === 'rebase') what = t('moving **{0}** onto **{1}**', s.theirs ?? '?', s.ours ?? '?') + (s.step && s.total ? ` (${t('step {0} of {1}', s.step, s.total)})` : '');
    else if (st.state === 'cherry-pick') what = t('copying commit **{0}** onto **{1}**', s.theirs ?? '?', s.ours ?? '?');
    else if (st.state === 'revert') what = t('undoing commit **{0}**', s.theirs ?? '?');
    const box = h('div', { class: 'banner' + (conflicts ? ' warn' : ' ok') });
    box.append(
      h('div', { class: 'banner-title' }, icon(conflicts ? 'warning' : 'pass'), h('b', null, (multi() ? repo.info.name + ': ' : '') + t('{0} in progress', name)), rich(' — ' + what)),
      h('div', { class: 'banner-text' }, conflicts ? tn(conflicts, '{n} file needs your decision. Open it from the "Conflicts" group below, choose what to keep, then press Continue.|{n} files need your decision. Open them from the "Conflicts" group below, choose what to keep, then press Continue.') : st.state === 'bisect' ? t('Bisect is running. Finish it from the terminal or abort.') : t('All conflicts are resolved. Press Continue to finish.')),
    );
    const btns = h('div', { class: 'banner-actions' });
    if (st.state !== 'bisect') btns.append(button({ label: t('Continue'), icon: 'debug-continue', cls: conflicts ? '' : 'primary', op: 'continueOp', onclick: () => action('continue', { repo: id }) }));
    if (st.state === 'rebase' || st.state === 'cherry-pick') btns.append(button({ label: t('Skip'), icon: 'debug-step-over', tip: t('Skip this commit\nLeaves out the commit that caused the conflict and continues with the next one.'), onclick: () => action('skip', { repo: id }) }));
    if (conflicts && !sandbox)
      btns.append(
        button({
          label: t('Resolve with Agent'),
          icon: 'sparkle',
          tip: t('Resolve with Agent\nPuts a request into the chat of your IDE\'s AI agent: which operation stopped, which files clash and what to keep. You send it, the agent edits the files, you check the result and press Continue. Nothing is staged or committed for you.'),
          onclick: () => action('agentResolve', { repo: id }),
        }),
      );
    btns.append(button({ label: t('Abort'), icon: 'debug-stop', op: 'abort', onclick: () => action('abort', { repo: id }) }));
    btns.append(button({ label: t('Help'), icon: 'question', cls: 'link', onclick: () => action('guide', { ref: 'conflicts' }) }));
    box.append(btns);
    banners.append(box);
  }
}

function renderToolbar(): void {
  clear(toolbar);
  const ahead = states.reduce((n, r) => n + (r.status?.ahead ?? 0), 0);
  const behind = states.reduce((n, r) => n + (r.status?.behind ?? 0), 0);
  const push = button({ icon: 'repo-push', op: 'push', onclick: () => action('push') });
  if (ahead) push.append(h('span', { class: 'badge-num' }, String(ahead)));
  const update = button({ icon: 'repo-pull', op: 'updateMerge', onclick: () => action('update') });
  if (behind) update.append(h('span', { class: 'badge-num' }, String(behind)));
  toolbar.append(
    update,
    push,
    button({ icon: 'cloud-download', op: 'fetch', onclick: () => action('fetch') }),
    h('span', { class: 'tb-sep' }),
    button({ icon: 'git-branch', tip: t('Branches…') + '\n' + t('Switch, create, merge, rebase and delete branches.'), onclick: () => call('command', { id: 'megagit.branches' }) }),
    button({ icon: 'archive', op: 'stash', onclick: () => action('stash') }),
    button({ icon: 'history', op: 'recover', onclick: () => action('recover') }),
    h('span', { class: 'spacer' }),
    button({ icon: viewMode === 'tree' ? 'list-flat' : 'list-tree', tip: viewMode === 'tree' ? t('Show as flat list') : t('Group by folders'), onclick: () => { viewMode = viewMode === 'tree' ? 'list' : 'tree'; void call('state', { key: 'viewMode', value: viewMode }); refresh(); } }),
    button({ icon: 'refresh', tip: t('Refresh\nRe-read the repository. Normally MegaGit notices changes by itself.'), onclick: () => call('refresh') }),
    button({ icon: 'git-commit', tip: t('Show Log\nThe history of commits as a graph.'), onclick: () => action('showLog') }),
    button({ icon: 'question', tip: t('Guide\n"I want to…" recipes and explanations of every Git operation, with pictures.'), onclick: () => action('guide') }),
  );
}

function updateSummary(): void {
  let ticked = 0;
  let total = 0;
  const reposWith = new Set<number>();
  for (const r of states) {
    for (const f of r.status?.files ?? []) {
      total++;
      if (tickOf(f) !== 'off') {
        ticked++;
        reposWith.add(r.info.id);
      }
    }
  }
  clear(summary);
  if (!states.length) return;
  if (ticked) summary.append(tn(ticked, '{n} file ticked|{n} files ticked') + (reposWith.size > 1 ? ' · ' + tn(reposWith.size, '{n} repository|{n} repositories') : ''));
  else if (total) summary.append(h('span', { class: 'dim' }, t('Nothing ticked: Commit will offer to take all changes')));
  else summary.append(h('span', { class: 'dim' }, t('No changes to commit')));
  commitBtn.textContent = amend.checked ? t('Amend Commit') : t('Commit');
  pushBtn.textContent = amend.checked ? t('Amend and Push…') : t('Commit and Push…');
}

async function doCommit(push: boolean): Promise<void> {
  if (busy) return;
  busy = true;
  commitBtn.disabled = pushBtn.disabled = true;
  try {
    const ok = await call<boolean>('commit', { message: message.value, amend: amend.checked, push, ...options });
    if (ok) {
      message.value = '';
      amend.checked = false;
      setState('draft', '');
      messages = await call<string[]>('messages');
      autoGrow();
    }
  } finally {
    busy = false;
    commitBtn.disabled = pushBtn.disabled = false;
    updateSummary();
  }
}

function autoGrow(): void {
  message.style.height = 'auto';
  message.style.height = Math.min(220, Math.max(74, message.scrollHeight + 2)) + 'px';
}

function renderWelcome(show: boolean): void {
  clear(welcomeBox);
  welcomeBox.classList.toggle('hidden', !show);
  if (!show) return;
  const choose = (level: string) => () => {
    void call('welcomed', { level });
    renderWelcome(false);
  };
  welcomeBox.append(
    h('div', { class: 'welcome-title' }, icon('rocket'), h('b', null, t('Welcome to MegaGit'))),
    h('p', null, t('How well do you know Git? MegaGit will explain as much as you need. You can change this any time in Settings.')),
    h(
      'div',
      { class: 'welcome-levels' },
      h('button', { class: 'level', onclick: choose('full') }, h('b', null, t('I am new to Git')), h('small', null, t('Explain every operation with a before/after picture and ask before anything changes.'))),
      h('button', { class: 'level', onclick: choose('risky') }, h('b', null, t('I know the basics')), h('small', null, t('Show previews only for operations that rewrite history or can lose work.'))),
      h('button', { class: 'level', onclick: choose('minimal') }, h('b', null, t('I am experienced')), h('small', null, t('Ask only before destructive operations. No hints.'))),
    ),
    h('button', { class: 'btn link', onclick: () => call('command', { id: 'megagit.tutorial' }) }, icon('mortar-board'), t('Take the interactive tutorial: learn Git by doing, in a safe sandbox')),
    h('button', { class: 'btn link', onclick: () => action('guide') }, icon('book'), t('Open the guide: "I want to…" recipes')),
  );
}

function applyInit(init: CommitInit): void {
  states = init.repos;
  messages = init.messages;
  viewMode = init.viewMode === 'list' ? 'list' : 'tree';
  setOps(init.ops, init.showTips);
  document.body.classList.toggle('multi', multi());
  document.body.classList.toggle('no-repo', !states.length);
  sandbox = init.tutorial;
  // The tutorial teaches writing messages by hand, and its sandbox is outside the workspace the agent works in.
  aiBtn.classList.toggle('hidden', sandbox);
  renderWelcome(init.welcome && states.length > 0);
  refresh();
  renderEmpty();
}

let emptyBox: HTMLElement;
function renderEmpty(): void {
  clear(emptyBox);
  emptyBox.classList.toggle('hidden', states.length > 0);
  if (states.length) return;
  emptyBox.append(
    icon('repo', 'big'),
    h('h3', null, t('No Git repository here yet')),
    h('p', null, t('A repository is a folder whose history Git remembers. Create one to start saving versions of your work.')),
    h(
      'div',
      { class: 'empty-actions' },
      button({ icon: 'add', label: t('Create Repository'), cls: 'primary', onclick: () => call('command', { id: 'megagit.init' }) }),
      sandbox ? null : button({ icon: 'cloud-download', label: t('Clone from Server'), onclick: () => call('command', { id: 'git.clone' }) }),
    ),
  );
  if (!sandbox) emptyBox.append(h('button', { class: 'btn link', onclick: () => call('command', { id: 'megagit.tutorial' }) }, icon('mortar-board'), t('New to Git? Take the interactive tutorial')));
  emptyBox.append(h('button', { class: 'btn link', onclick: () => action('guide') }, icon('book'), t('Open the Guide')));
}

export function mountCommit(root: HTMLElement): void {
  toolbar = h('div', { class: 'toolbar' });
  banners = h('div', { class: 'banners' });
  loadbar = h('div', { class: 'loadbar', role: 'progressbar' });
  welcomeBox = h('div', { class: 'welcome hidden' });
  emptyBox = h('div', { class: 'empty hidden' });
  list = new VList(ROW, renderRow, 'changes');
  list.el.addEventListener('click', e => {
    const i = list.indexOf(e);
    if (i >= 0) activate(i, e);
  });
  list.el.addEventListener('dblclick', e => {
    const i = list.indexOf(e);
    if (i >= 0 && rows[i].type === 'file') openDiff(rows[i], true);
  });
  list.el.addEventListener('contextmenu', e => {
    e.preventDefault();
    const i = list.indexOf(e);
    const row = rows[i];
    if (!row) return;
    if (row.type === 'file' || row.type === 'dir' || row.type === 'group') {
      if (row.type === 'file' && !selected.has(row.key)) {
        selected.clear();
        selected.add(row.key);
        focus = anchor = i;
        list.refresh();
      }
      fileMenu(e.clientX, e.clientY, row);
    } else if (row.type === 'stash') stashMenu(e.clientX, e.clientY, row);
    else if (row.type === 'repo') {
      const el = (e.target as HTMLElement).closest('.row') as HTMLElement;
      repoMenu(el, row.repo);
    }
  });
  list.el.addEventListener('keydown', e => {
    const move = (to: number) => {
      const old = focus;
      focus = Math.max(0, Math.min(rows.length - 1, to));
      const row = rows[focus];
      if (row?.type === 'file') {
        if (e.shiftKey && anchor >= 0) {
          selected.clear();
          for (let k = Math.min(anchor, focus); k <= Math.max(anchor, focus); k++) if (rows[k].type === 'file') selected.add(rows[k].key);
        } else {
          selected.clear();
          selected.add(row.key);
          anchor = focus;
        }
        list.refresh();
      } else {
        list.refreshRow(old);
        list.refreshRow(focus);
      }
      list.reveal(focus);
    };
    const row = rows[focus];
    if (e.key === 'ArrowDown') move(focus + 1);
    else if (e.key === 'ArrowUp') move(focus - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(rows.length - 1);
    else if (e.key === 'Enter' && row) {
      if (row.type === 'file') openDiff(row, true);
      else activate(focus, e);
    } else if (e.key === ' ' && row?.type === 'hunk') {
      void toggleHunk(row.repo, row.file!, row.hunk!);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && row?.type === 'file' && canSplit(row.file!)) {
      if ((e.key === 'ArrowRight') !== openFiles.has(row.key)) toggleFileOpen(row.repo, row.file!);
    } else if (e.key === ' ' && row) {
      const files = row.type === 'file' ? (selected.size > 1 && selected.has(row.key) ? selectedFiles(row.repo) : [row.file!]) : row.files ?? [];
      if (files.length) void toggle(row.repo, files, tickOfMany(files.filter(f => f.kind !== 'conflict')) !== 'on');
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && row && (row.type === 'repo' || row.type === 'group' || row.type === 'dir')) {
      if ((e.key === 'ArrowLeft') !== collapsed.has(row.key)) activate(focus, e);
    } else if (e.key === 'Delete' && row?.type === 'file') {
      void action('rollback', { repo: row.repo.info.id, files: selected.size > 1 ? selectedFiles(row.repo) : [row.file!] });
    } else if (e.key === 'ContextMenu' && row) {
      const r = list.el.getBoundingClientRect();
      fileMenu(r.left + 60, r.top + focus * ROW - list.el.scrollTop + ROW, row);
    } else return;
    e.preventDefault();
  });

  message = h('textarea', { class: 'message', placeholder: t('Commit message: what did you change and why?\nFirst line — short summary. Ctrl+Enter to commit.'), spellcheck: true, 'aria-label': t('Commit message') });
  message.value = getState('draft', '');
  message.addEventListener('input', () => {
    setState('draft', message.value);
    autoGrow();
  });
  message.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void doCommit(e.shiftKey);
    }
  });
  amend = h('input', { type: 'checkbox', id: 'amend' });
  amend.addEventListener('change', async () => {
    if (amend.checked && !message.value.trim()) {
      const last = await call<string | undefined>('lastMessage', states.length === 1 ? { repo: states[0].info.id } : {});
      if (last && amend.checked) {
        message.value = last;
        autoGrow();
      }
    }
    updateSummary();
  });
  commitBtn = h('button', { class: 'btn primary', 'data-op': 'commit', onclick: () => doCommit(false) }, t('Commit'));
  pushBtn = h('button', { class: 'btn', 'data-op': 'push', 'data-tip-title': t('Commit and Push'), onclick: () => doCommit(true) }, t('Commit and Push…'));
  summary = h('div', { class: 'summary' });
  const historyBtn = button({
    icon: 'history',
    cls: 'ghost',
    tip: t('Recent messages\nReuse one of your previous commit messages.'),
    onclick: e => {
      const items: MenuItem[] = messages.length
        ? messages.slice(0, 15).map(m => ({ label: m.split('\n')[0].slice(0, 70), run: () => { message.value = m; setState('draft', m); autoGrow(); message.focus(); } }))
        : [{ label: t('No previous messages yet'), disabled: true }];
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      showMenu(r.right, r.top - Math.min(15, items.length) * 26 - 12, items, true);
    },
  });
  // The AI of the IDE writes the message: at once where the IDE has a model for extensions, through the agent chat elsewhere.
  aiBtn = button({
    icon: 'sparkle',
    cls: 'ghost',
    tip: t('Write the message with AI\nThe AI of your IDE describes the ticked changes, following your rules from the settings. Where the IDE only has an agent chat, the request opens there for you to send. Anything you already typed is passed on as notes.'),
    onclick: async () => {
      if (aiBtn.disabled) return;
      aiBtn.disabled = true;
      aiBtn.firstElementChild!.className = 'codicon codicon-loading spin';
      try {
        await call('generateMessage', { draft: message.value });
      } finally {
        aiBtn.disabled = false;
        aiBtn.firstElementChild!.className = 'codicon codicon-sparkle';
      }
    },
  });
  const optionsBtn = button({
    icon: 'settings-gear',
    cls: 'ghost',
    tip: t('Commit options'),
    onclick: e => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      showMenu(r.right, r.top - 96, [
        { label: t('AI: rules for commit messages…'), icon: 'sparkle', run: () => call('command', { id: 'workbench.action.openSettings', args: ['megagit.ai'] }), hint: t('AI: rules for commit messages') + '\n' + t('Opens the settings with the prompt the AI follows when it writes a commit message: structure, language, prefixes.') },
        { label: t('Sign-off (add "Signed-off-by" line)'), checked: options.signoff, run: () => (options.signoff = !options.signoff), hint: t('Sign-off') + '\n' + t('Some projects require this line as a statement that you have the right to submit the code.') },
        { label: t('Skip commit checks (hooks)'), checked: options.noVerify, run: () => (options.noVerify = !options.noVerify), hint: t('Skip commit checks') + '\n' + t('Projects may run automatic checks (linters, tests) before each commit. Skip them only if you know why.') },
      ], true);
    },
  });
  const box = h(
    'div',
    { class: 'commit-box' },
    h('div', { class: 'msg-wrap' }, message, h('div', { class: 'msg-tools' }, aiBtn, historyBtn, optionsBtn)),
    h('div', { class: 'commit-opts' }, h('label', { class: 'amend', for: 'amend', 'data-op': 'amend' }, amend, t('Amend')), summary),
    h('div', { class: 'commit-btns' }, commitBtn, pushBtn),
  );
  root.className = 'commit';
  root.append(toolbar, loadbar, welcomeBox, banners, list.el, emptyBox, box);
  autoGrow();

  on<CommitInit>('init', applyInit);
  on<RepoState>('status', s => {
    const i = states.findIndex(r => r.info.id === s.info.id);
    if (i < 0) return;
    states[i] = s;
    if (expandedStashes.has(s.info.id)) void call<Stash[]>('stashes', { repo: s.info.id }).then(l => { stashCache.set(s.info.id, l); refresh(); });
    // Drop selections of files that no longer exist.
    const alive = new Set(states.flatMap(r => (r.status?.files ?? []).map(f => fileKey(r, f))));
    for (const k of [...selected]) if (!alive.has(k)) selected.delete(k);
    for (const f of s.status?.files ?? []) {
      const k = fileKey(s, f);
      if (!openFiles.has(k)) continue;
      if (canSplit(f)) void loadHunks(s, f);
      else openFiles.delete(k);
    }
    for (const k of [...openFiles]) {
      if (alive.has(k)) continue;
      openFiles.delete(k);
      hunkCache.delete(k);
    }
    refresh();
  });
  // Git was asked again and the list of files is the same; the text of an opened file may still have changed.
  on<number>('touch', id => {
    const s = states.find(r => r.info.id === id);
    for (const f of s?.status?.files ?? []) if (openFiles.has(fileKey(s!, f)) && canSplit(f)) void loadHunks(s!, f);
  });
  on<{ id: number; busy: boolean }>('busy', b => {
    const repo = states.find(r => r.info.id === b.id);
    if (!repo || repo.busy === b.busy) return;
    repo.busy = b.busy;
    refresh();
  });
  on<string>('message', m => {
    message.value = m;
    setState('draft', m);
    autoGrow();
  });
  on('focusMessage', () => message.focus());
  // Until the backend answers there is nothing to list; an empty view would look broken.
  const starting = (seconds: number) => {
    if (states.length) return;
    document.body.classList.add('no-repo');
    clear(emptyBox);
    emptyBox.classList.remove('hidden');
    emptyBox.append(icon('loading', 'spin big'), h('p', null, seconds < 8 ? t('Looking for repositories…') : t('MegaGit has not answered yet: the IDE may still be starting. If nothing changes, run "Developer: Reload Window" from the Command Palette.')));
  };
  starting(0);
  void callInit<CommitInit>(starting).then(applyInit);
}
