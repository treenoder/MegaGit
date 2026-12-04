// The Log view: branches tree, commit graph table, commit details.
import type { MenuEntry } from '../core/branches';
import { CommitDetails, CommitFile, CommitRow, LogFilter, Ref, RepoInfo } from '../core/git/types';
import { GraphBuilder, GraphRow, SEG_BOTTOM, SEG_FULL } from '../core/graph';
import type { DialogSpec } from '../core/host';
import { t, tn } from '../core/i18n';
import type { LogInit, RepoHead } from '../core/views/log';
import { WebRepo, messageLinks } from '../core/weblinks';
import { mountDialog } from './dialog';
import { action, call, callInit, getState, on, setState } from './rpc';
import { MenuItem, VList, button, clear, closeMenu, fmtFull, fmtTime, h, icon, menuBelow, setOps, showMenu, splitter, statusClass, statusTitle } from './ui';

const ROW = 24;
const LANE = 14;
const MAX_LANES = 16;
const STRIPE = 4;

let repos: RepoInfo[] = [];
let refs: Record<number, Ref[]> = {};
let heads: Record<number, RepoHead> = {};
/** The server of every repository (GitHub, Azure DevOps…); a workspace may mix several. */
let servers: Record<number, WebRepo> = {};
let filter: LogFilter = {};
let rows: CommitRow[] = [];
let graph: GraphRow[] = [];
let builder = new GraphBuilder();
let done = false;
let loading = false;
let request = 0;
let labels = new Map<string, Ref[]>();
const selected = new Set<number>();
let focus = -1;
let anchor = -1;
let details: CommitDetails | undefined;
let detailsKey = '';
let pendingSelect: { repo: number; hash: string } | undefined;
let palette: string[] = [];
let showTips = true;

let list: VList;
let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;
let toolbar: HTMLElement;
let branchesPane: HTMLElement;
let branchTree: HTMLElement;
let detailsPane: HTMLElement;
let commitsPane: HTMLElement;
let emptyBox: HTMLElement;
let statusLine: HTMLElement;
let searchInput: HTMLInputElement;
let branchQuery = '';
const expanded = new Set<string>(getState<string[]>('expanded', []));

const multi = () => repos.length > 1;
const hasGraph = () => !(filter.text || filter.code || filter.author || filter.days || filter.path);
/** The search box looks into commit messages (false) or into the changed code (true). */
let searchCode = false;
const key = (c: CommitRow) => c[7] + ':' + c[0];
const laneX = (l: number) => (multi() ? STRIPE : 0) + 11 + Math.min(l, MAX_LANES) * LANE;
const graphWidth = (g: GraphRow | undefined) => (multi() ? STRIPE : 0) + 11 + (g && hasGraph() ? Math.min(g.width, MAX_LANES + 1) * LANE : LANE) + 2;

// ------------------------------------------------------------------ data

function rebuildLabels(): void {
  labels = new Map();
  for (const id in refs) {
    for (const r of refs[id]) {
      if (r.kind === 'stash') continue;
      const k = id + ':' + r.hash;
      const arr = labels.get(k);
      if (arr) arr.push(r);
      else labels.set(k, [r]);
    }
  }
  const rank = (r: Ref) => (r.current ? 0 : r.kind === 'head' ? 1 : r.kind === 'remote' ? 2 : 3);
  for (const arr of labels.values()) arr.sort((a, b) => rank(a) - rank(b));
}

function appendRows(newRows: CommitRow[]): void {
  const withGraph = hasGraph();
  for (const c of newRows) {
    rows.push(c);
    graph.push(withGraph ? builder.add(c[0], c[1] ? c[1].split(' ') : []) : { col: 0, color: c[7], segs: [], width: 1 });
  }
}

async function reload(keep = false): Promise<void> {
  const my = ++request;
  const keepKeys = keep ? [...selected].map(i => rows[i]).filter(Boolean).map(key) : [];
  const focusKey = keep && rows[focus] ? key(rows[focus]) : '';
  const count = keep ? Math.max(1000, rows.length) : 1000;
  loading = true;
  updateStatus();
  let res: { rows: CommitRow[]; done: boolean };
  try {
    res = await call('load', { reset: true, filter, count });
  } catch (e) {
    if (my === request) {
      loading = false;
      showEmpty(String((e as Error).message));
    }
    return;
  }
  if (my !== request) return;
  rows = [];
  graph = [];
  builder = new GraphBuilder();
  appendRows(res.rows);
  done = res.done;
  loading = false;
  selected.clear();
  focus = -1;
  if (keepKeys.length || pendingSelect) {
    const want = new Set(keepKeys);
    const sel = pendingSelect ? pendingSelect.repo + ':' + pendingSelect.hash : '';
    for (let i = 0; i < rows.length; i++) {
      const k = key(rows[i]);
      if (want.has(k)) selected.add(i);
      if (k === focusKey) focus = i;
      if (sel && (k === sel || (rows[i][7] === pendingSelect!.repo && rows[i][0].startsWith(pendingSelect!.hash)))) {
        selected.clear();
        selected.add(i);
        focus = i;
        pendingSelect = undefined;
        break;
      }
    }
    if (focus < 0 && selected.size) focus = Math.min(...selected);
  }
  anchor = focus;
  list.setCount(rows.length);
  if (!keep) list.el.scrollTop = 0;
  if (focus >= 0 && !keep) list.reveal(focus);
  draw();
  updateStatus();
  renderToolbar();
  showEmpty();
  void loadDetails();
}

async function loadMore(): Promise<void> {
  if (loading || done) return;
  const my = request;
  loading = true;
  updateStatus();
  try {
    const res = await call<{ rows: CommitRow[]; done: boolean; stale: boolean }>('load', { count: 4000 });
    if (my !== request || res.stale) return;
    appendRows(res.rows);
    done = res.done;
    list.setCount(rows.length);
    draw();
  } finally {
    if (my === request) {
      loading = false;
      updateStatus();
    }
  }
}

function updateStatus(): void {
  if (!statusLine) return;
  clear(statusLine);
  if (loading) statusLine.append(icon('loading', 'spin'), t('Loading…'));
  else if (rows.length) statusLine.append(done ? tn(rows.length, '{n} commit|{n} commits') : tn(rows.length, '{n} commit loaded, scroll for more|{n} commits loaded, scroll for more'));
  if (!loading && showTips && rows.length) statusLine.append(h('span', { class: 'hint' }, t('Click a commit to see its changes · Right-click for actions · Hover any action to learn what it does')));
}

function showEmpty(error?: string): void {
  clear(emptyBox);
  emptyBox.classList.toggle('hidden', rows.length > 0 && !error);
  if (rows.length && !error) return;
  if (error) {
    emptyBox.append(icon('error', 'big'), h('p', null, error));
    return;
  }
  if (loading) return;
  if (!repos.length) {
    emptyBox.append(
      icon('repo', 'big'),
      h('h3', null, t('No Git repository here yet')),
      h('p', null, t('A repository is a folder whose history Git remembers. Create one to start saving versions of your work.')),
      h('div', { class: 'empty-actions' }, button({ icon: 'add', label: t('Create Repository'), cls: 'primary', onclick: () => call('command', { id: 'megagit.init' }) }), button({ icon: 'book', label: t('Open the Guide'), onclick: () => action('guide') })),
    );
  } else if (filter.text || filter.code || filter.author || filter.days || filter.path || filter.refs?.length || filter.repos?.length) {
    emptyBox.append(icon('search', 'big'), h('h3', null, t('No commits match the filters')), h('div', { class: 'empty-actions' }, button({ icon: 'clear-all', label: t('Clear Filters'), onclick: () => setFilter({}) })));
  } else {
    emptyBox.append(
      icon('git-commit', 'big'),
      h('h3', null, t('No commits yet')),
      h('p', null, t('History appears here after your first commit. Open the Commit view, tick the files and press Commit.')),
      h('div', { class: 'empty-actions' }, button({ icon: 'check', label: t('Open Commit View'), cls: 'primary', onclick: () => call('command', { id: 'megagit.showCommit' }) }), button({ icon: 'book', label: t('Show Me How'), onclick: () => action('guide', { ref: 'first-commit' }) })),
    );
  }
}

let searchMode: HTMLElement | undefined;

function syncSearchMode(): void {
  if (!searchMode || !searchInput) return;
  searchMode.classList.toggle('on', searchCode);
  searchMode.dataset.tip = searchCode
    ? t('Searching in changed code\nShows the commits that added or removed the text you type — in any file. The way to find when a function or a setting appeared or disappeared. Click to search in commit messages again.')
    : t('Search in changed code\nNow the search looks at commit messages. Click to look into the changes instead: it finds the commits that added or removed the text you type.');
  searchInput.placeholder = searchCode ? t('Search: text in changed code') : t('Search: text or commit ID');
}

function applySearch(): void {
  const value = searchInput.value.trim() || undefined;
  setFilter({ ...filter, text: searchCode ? undefined : value, code: searchCode ? value : undefined });
}

function setFilter(f: LogFilter): void {
  filter = f;
  if (f.code) searchCode = true;
  const shown = (searchCode ? f.code : f.text) ?? '';
  if (searchInput && searchInput.value.trim() !== shown) searchInput.value = shown;
  syncSearchMode();
  renderToolbar();
  renderBranches();
  void reload();
}

// ------------------------------------------------------------------ graph canvas

function readPalette(): void {
  const cs = getComputedStyle(document.body);
  palette = [];
  for (let i = 0; i < 8; i++) palette.push(cs.getPropertyValue('--mg-g' + i).trim() || '#888');
}

function draw(): void {
  if (!canvas) return;
  const el = list.el;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.min(el.clientWidth, laneX(MAX_LANES + 1) + 8);
  const hgt = el.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = hgt + 'px';
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, hgt);
  if (!rows.length) return;
  const top = el.scrollTop;
  const first = Math.max(0, Math.floor(top / ROW));
  const last = Math.min(rows.length - 1, Math.ceil((top + hgt) / ROW));
  const withGraph = hasGraph();
  const n = palette.length;
  ctx.lineWidth = 1.7;
  ctx.lineCap = 'round';
  const half = ROW / 2;
  if (withGraph) {
    for (let i = first; i <= last; i++) {
      const segs = graph[i].segs;
      const y = i * ROW - top;
      const mid = y + half;
      for (let k = 0; k < segs.length; k += 4) {
        const x1 = laneX(segs[k]);
        const x2 = laneX(segs[k + 1]);
        const type = segs[k + 3];
        ctx.strokeStyle = palette[segs[k + 2] % n];
        ctx.beginPath();
        if (type === SEG_FULL) {
          ctx.moveTo(x1, y);
          ctx.lineTo(x1, y + ROW);
        } else if (type === SEG_BOTTOM) {
          ctx.moveTo(x1, mid);
          if (x1 === x2) ctx.lineTo(x2, y + ROW);
          else ctx.bezierCurveTo(x1, y + ROW, x2, mid, x2, y + ROW);
        } else {
          ctx.moveTo(x1, y);
          if (x1 === x2) ctx.lineTo(x2, mid);
          else ctx.bezierCurveTo(x1, mid, x2, y, x2, mid);
        }
        ctx.stroke();
      }
    }
  }
  const bg = getComputedStyle(el).backgroundColor || '#1e1e1e';
  for (let i = first; i <= last; i++) {
    const g = graph[i];
    const c = rows[i];
    const x = laneX(withGraph ? g.col : 0);
    const mid = i * ROW - top + half;
    const color = withGraph ? palette[g.color % n] : palette[c[7] % n];
    const isHead = heads[c[7]]?.oid === c[0];
    const isMerge = c[1].includes(' ');
    ctx.beginPath();
    ctx.arc(x, mid, isHead ? 5 : isMerge ? 3.2 : 4, 0, Math.PI * 2);
    ctx.fillStyle = isHead ? bg : color;
    ctx.fill();
    if (isHead) {
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.lineWidth = 1.7;
    }
  }
}

// ------------------------------------------------------------------ rows

function refPill(ref: Ref, repo: number): HTMLElement {
  const ic = ref.kind === 'tag' ? 'tag' : ref.kind === 'remote' ? 'cloud' : 'git-branch';
  const kind = ref.kind === 'tag' ? t('Tag') : ref.kind === 'remote' ? t('Branch on the server') : ref.current ? t('Current branch (you are here)') : t('Local branch');
  let extra = '';
  if (ref.kind === 'head' && ref.upstream) {
    if (ref.gone) extra = '\n' + t('Its server branch was deleted.');
    else if (ref.ahead || ref.behind) extra = '\n' + t('{0} to push, {1} to get from the server.', ref.ahead ?? 0, ref.behind ?? 0);
    else extra = '\n' + t('In sync with {0}.', ref.upstream);
  }
  return h(
    'span',
    { class: `ref ref-${ref.kind}` + (ref.current ? ' current' : ''), 'data-ref': ref.name, 'data-repo': repo, 'data-tip': `${kind}: ${ref.name}\n${t('Click for actions.')}${extra}` },
    icon(ic),
    ref.name,
  );
}

function renderRow(i: number): HTMLElement {
  const c = rows[i];
  const head = heads[c[7]];
  const isHead = head?.oid === c[0];
  const row = h('div', { class: 'row' + (selected.has(i) ? ' sel' : '') + (i === focus ? ' focus' : '') + (c[1].includes(' ') ? ' merge' : '') + (isHead ? ' head' : '') });
  if (multi()) row.append(h('span', { class: 'repo-stripe rc' + (repos[c[7]]?.color ?? 0) % 8 }));
  const subj = h('div', { class: 'c-subj' });
  subj.style.paddingLeft = graphWidth(graph[i]) + 'px';
  const ls = labels.get(key(c));
  if (isHead && head && !head.head) subj.append(h('span', { class: 'ref ref-detached', 'data-tip': t('HEAD: you are here, not on any branch (detached).\nCheckout a branch to continue normal work.') }, icon('target'), 'HEAD'));
  if (ls) {
    for (let k = 0; k < ls.length && k < 4; k++) subj.append(refPill(ls[k], c[7]));
    if (ls.length > 4) subj.append(h('span', { class: 'ref ref-more', 'data-tip': ls.slice(4).map(r => r.name).join('\n') }, '+' + (ls.length - 4)));
  }
  subj.append(h('span', { class: 'subj-text' }, c[6]));
  row.append(subj);
  if (multi()) row.append(h('div', { class: 'c-repo' }, repos[c[7]]?.name ?? ''));
  row.append(h('div', { class: 'c-author' }, c[2]), h('div', { class: 'c-date' }, fmtTime(c[4])));
  return row;
}

function select(i: number, mode: 'single' | 'toggle' | 'range'): void {
  if (i < 0 || i >= rows.length) return;
  const before = new Set(selected);
  const oldFocus = focus;
  if (mode === 'single') {
    selected.clear();
    selected.add(i);
    anchor = i;
  } else if (mode === 'toggle') {
    if (selected.has(i) && selected.size > 1) selected.delete(i);
    else selected.add(i);
    anchor = i;
  } else {
    const a = anchor < 0 ? i : anchor;
    selected.clear();
    for (let k = Math.min(a, i); k <= Math.max(a, i); k++) selected.add(k);
  }
  focus = i;
  for (const k of new Set([...before, ...selected, oldFocus, focus])) {
    if (before.has(k) !== selected.has(k) || k === oldFocus || k === focus) list.refreshRow(k);
  }
  list.reveal(i);
  scheduleDetails();
}

let detailsTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleDetails(): void {
  if (detailsTimer) clearTimeout(detailsTimer);
  detailsTimer = setTimeout(() => void loadDetails(), 50);
}

// ------------------------------------------------------------------ commit menu

function selectedHashes(): { repo: number; hashes: string[] } | undefined {
  const idx = [...selected].sort((a, b) => a - b);
  if (!idx.length) return undefined;
  const repo = rows[focus >= 0 && selected.has(focus) ? focus : idx[0]][7];
  return { repo, hashes: idx.filter(i => rows[i][7] === repo).map(i => rows[i][0]) };
}

function commitMenu(x: number, y: number): void {
  const sel = selectedHashes();
  if (!sel) return;
  const { repo, hashes } = sel;
  const one = hashes.length === 1;
  const c = rows[focus];
  const head = heads[repo];
  const isHead = one && head?.oid === hashes[0];
  const cur = head?.head ?? 'HEAD';
  const run = (id: string) => () => action(id, { repo, hashes });
  const items: MenuItem[] = [
    { label: one ? t('Copy Commit ID') : t('Copy Commit IDs'), icon: 'copy', run: run('copyHash'), hint: t('Copy Commit ID') + '\n' + t('The ID (hash) is the unique name of a commit. Paste it into chats or bug reports.') },
    { separator: true },
  ];
  if (one) {
    items.push(
      { label: t('Show All Changes'), icon: 'diff-multiple', run: () => call('diffAll', { repo, hash: hashes[0] }), hint: t('Show All Changes') + '\n' + t('Opens every file changed by this commit in one scrollable diff.') },
      { label: t('Compare with My Files'), icon: 'diff', run: run('compareWorking'), hint: t('Compare with My Files') + '\n' + t('Shows how your current files differ from this commit.') },
      { separator: true },
      { label: t('New Branch from Here…'), icon: 'git-branch', op: 'newBranch', run: run('newBranchFrom') },
      { label: t('New Tag…'), icon: 'tag', op: 'tag', run: run('newTagAt') },
      { label: t('Checkout This Revision'), icon: 'eye', op: 'checkoutRevision', run: run('checkoutRevision') },
      { separator: true },
    );
  }
  items.push({ label: one ? t('Cherry-Pick onto {0}', cur) : t('Cherry-Pick {0} Commits onto {1}', hashes.length, cur), icon: 'git-pull-request-go-to-changes', op: 'cherryPick', run: run('cherryPick') });
  if (one) items.push({ label: t('Revert Commit'), icon: 'discard', op: 'revert', run: run('revert') });
  items.push({ separator: true });
  if (isHead) items.push({ label: t('Undo Commit…'), icon: 'debug-step-back', op: 'undoCommit', run: () => action('undoCommit', { repo }) });
  if (one) {
    items.push(
      { label: t('Edit Commit Message…'), icon: 'edit', op: 'reword', run: run('reword') },
      { label: t('Drop Commit…'), icon: 'trash', op: 'drop', danger: true, run: run('drop') },
      { label: t('Reset {0} to Here…', cur), icon: 'history', op: 'reset', danger: true, run: run('reset') },
      { label: t('Rework Commits from Here…'), icon: 'list-ordered', run: run('interactiveRebase'), hint: t('Rework Commits from Here…') + '\n' + t('Interactive rebase in one screen: reorder, join, reword or remove this commit and all newer ones of the branch.') },
    );
  } else {
    items.push({ label: t('Squash {0} Commits…', hashes.length), icon: 'fold', op: 'squash', run: run('squash') });
  }
  items.push(
    { separator: true },
    { label: t('Copy as Patch'), icon: 'clippy', run: run('patchCopy'), hint: t('Copy as Patch') + '\n' + t('A patch is a text file with the changes of a commit. It can be sent by mail or chat and applied elsewhere.') },
    { label: t('Save as Patch File…'), icon: 'save', run: run('patchSave') },
  );
  const server = servers[repo];
  if (one && server) {
    items.push(
      { separator: true },
      { label: t('Open on {0}', server.name), icon: 'link-external', run: run('openOnServer'), hint: t('Open on {0}', server.name) + '\n' + t('Shows this commit in the browser, on the server of its repository.') },
      { label: t('Copy Link to Commit'), icon: 'link', run: run('copyServerLink'), hint: t('Copy Link to Commit') + '\n' + t('A web address of this commit on the server: paste it into a chat or a task for a colleague.') },
    );
  }
  if (one && c) {
    const ls = labels.get(key(c)) ?? [];
    if (ls.length) items.push({ separator: true });
    for (const r of ls.slice(0, 6)) items.push({ label: t('Branch / tag "{0}" ▸', r.name), icon: r.kind === 'tag' ? 'tag' : 'git-branch', run: () => void refMenuAt(x, y, repo, r.name) });
  }
  showMenu(x, y, items);
}

async function refMenuAt(x: number, y: number, repo: number, ref: string): Promise<void> {
  const entries = await call<MenuEntry[]>('refMenu', { repo, ref });
  if (!entries?.length) return;
  const items: MenuItem[] = [];
  for (const e of entries) {
    if (e.separatorBefore) items.push({ separator: true });
    items.push({ label: e.label, icon: e.icon, op: e.op, danger: e.danger, run: () => action(e.id, { repo, ref }) });
  }
  showMenu(x, y, items);
}

// ------------------------------------------------------------------ details

async function loadDetails(): Promise<void> {
  const c = rows[focus];
  if (!c || !selected.has(focus)) {
    details = undefined;
    detailsKey = '';
    renderDetails();
    return;
  }
  const k = key(c);
  if (k === detailsKey && details) return;
  detailsKey = k;
  const d = await call<CommitDetails | undefined>('details', { repo: c[7], hash: c[0] }).catch(() => undefined);
  if (detailsKey !== k) return;
  details = d;
  renderDetails();
}

/** Text of a commit message where "#123" and the like lead to the task or pull request on the server. */
function linked(text: string, repo: number): (string | HTMLElement)[] {
  const server = servers[repo];
  const links = server ? messageLinks(server, text) : [];
  if (!links.length) return [text];
  const out: (string | HTMLElement)[] = [];
  let pos = 0;
  for (const l of links) {
    if (l.start > pos) out.push(text.slice(pos, l.start));
    out.push(h('a', { class: 'd-link', href: '#', 'data-tip': t('Open on {0}', server.name) + '\n' + l.url, onclick: (e: Event) => (e.preventDefault(), void call('openUrl', { url: l.url })) }, text.slice(l.start, l.end)));
    pos = l.end;
  }
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

function renderDetails(): void {
  clear(detailsPane);
  const d = details;
  if (!d) {
    detailsPane.append(h('div', { class: 'placeholder' }, icon('git-commit', 'big'), h('p', null, selected.size > 1 ? tn(selected.size, '{n} commit selected|{n} commits selected') : t('Select a commit to see what was changed in it.'))));
    return;
  }
  const repo = d.repo;
  const ls = labels.get(repo + ':' + d.hash) ?? [];
  const head = h('div', { class: 'd-head' });
  head.append(h('div', { class: 'd-subject' }, ...linked(d.subject, repo)));
  if (d.body) head.append(h('pre', { class: 'd-body' }, ...linked(d.body, repo)));
  const meta = h('div', { class: 'd-meta' });
  meta.append(
    h('div', null, icon('account'), h('b', null, d.author), h('span', { class: 'dim' }, ` <${d.email}>`)),
    h('div', { 'data-tip': d.committer !== d.author || d.commitTime !== d.authorTime ? t('Committed by {0} on {1}', d.committer, fmtFull(d.commitTime)) : undefined }, icon('calendar'), fmtFull(d.authorTime)),
    h(
      'div',
      { class: 'd-hash', 'data-tip': t('Commit ID (hash)\nClick to copy. The first 8 characters are usually enough to find a commit.'), onclick: () => action('copyHash', { repo, hashes: [d.hash] }) },
      icon('git-commit'),
      h('code', null, d.hash.slice(0, 10)),
      icon('copy', 'dim'),
    ),
  );
  if (multi()) meta.append(h('div', null, icon('repo'), repos[repo]?.name ?? ''));
  if (d.parents.length > 1) meta.append(h('div', { 'data-tip': t('Merge commit\nIt joins two lines of history. The file list shows what the merged branch brought in.') }, icon('git-merge'), t('Merge of {0} parents', d.parents.length)));
  if (ls.length) {
    const box = h('div', { class: 'd-refs' });
    for (const r of ls) box.append(refPill(r, repo));
    meta.append(box);
  }
  head.append(meta);
  const files = h('div', { class: 'd-files' });
  const bar = h(
    'div',
    { class: 'd-files-bar' },
    h('span', null, tn(d.files.length, '{n} changed file|{n} changed files')),
    h('span', { class: 'spacer' }),
    d.files.length > 1 ? button({ icon: 'diff-multiple', tip: t('Show All Changes') + '\n' + t('Opens every file changed by this commit in one scrollable diff.'), onclick: () => call('diffAll', { repo, hash: d.hash }) }) : null,
  );
  files.append(bar);
  const listEl = h('div', { class: 'file-list' });
  const max = 1500;
  d.files.slice(0, max).forEach(f => listEl.append(fileRow(d, f)));
  if (d.files.length > max) listEl.append(h('div', { class: 'dim pad' }, tn(d.files.length - max, '…and {n} more|…and {n} more')));
  files.append(listEl);
  detailsPane.append(head, files);
}

function fileRow(d: CommitDetails, f: CommitFile): HTMLElement {
  const slash = f.path.lastIndexOf('/');
  const name = slash < 0 ? f.path : f.path.slice(slash + 1);
  const dir = slash < 0 ? '' : f.path.slice(0, slash);
  const open = (pin: boolean) => call('diff', { repo: d.repo, hash: d.hash, parent: d.parents[0], file: f, pin });
  const row = h(
    'div',
    { class: 'file', tabIndex: 0, title: f.orig ? `${f.orig} → ${f.path}` : f.path, onclick: () => open(false), ondblclick: () => open(true) },
    h('span', { class: 'st ' + statusClass(f.status), 'data-tip': statusTitle(f.status) }, f.status),
    h('span', { class: 'f-name ' + statusClass(f.status) }, name),
    h('span', { class: 'f-dir' }, dir),
    f.add !== undefined ? h('span', { class: 'f-stat' }, f.add ? h('span', { class: 'add' }, '+' + f.add) : null, f.del ? h('span', { class: 'del' }, '−' + f.del) : null) : null,
  );
  row.addEventListener('keydown', e => {
    if (e.key === 'Enter') void open(true);
    else if (e.key === 'ArrowDown') (row.nextElementSibling as HTMLElement | null)?.focus();
    else if (e.key === 'ArrowUp') (row.previousElementSibling as HTMLElement | null)?.focus();
    else return;
    e.preventDefault();
  });
  row.addEventListener('contextmenu', e => {
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      { label: t('Show Diff'), icon: 'diff', run: () => open(true) },
      { label: t('Open Current Version of File'), icon: 'go-to-file', disabled: f.status === 'D', run: () => call('openFile', { repo: d.repo, path: f.path }) },
      { separator: true },
      { label: t('Compare This Version with My File'), icon: 'diff-single', disabled: f.status === 'D', run: () => action('compareFileWith', { repo: d.repo, hashes: [d.hash], files: [{ path: f.path }] }), hint: t('Compare This Version with My File') + '\n' + t('Shows how the file on your disk differs from the file as it was in this commit.') },
      { label: t('Get This Version of the File…'), icon: 'desktop-download', disabled: f.status === 'D', run: () => action('fileFromRevision', { repo: d.repo, hashes: [d.hash], files: [{ path: f.path }] }), hint: t('Get This Version of the File…') + '\n' + t('Gives your file the content it had in this commit. Only this file changes; you review and commit the result yourself.') },
      { label: t('Take Back the Changes of This File…'), icon: 'discard', run: () => action('revertFileChanges', { repo: d.repo, hashes: [d.hash], files: [{ path: f.path }] }), hint: t('Take Back the Changes of This File…') + '\n' + t('Undoes what this commit did to this one file. The rest of the commit and later changes stay.') },
      { separator: true },
      { label: t('Show History of This File'), icon: 'history', op: 'history', run: () => action('history', { repo: d.repo, files: [{ path: f.path }] }) },
      { label: t('Copy Path'), icon: 'copy', run: () => action('copyPath', { repo: d.repo, files: [{ path: f.path }] }) },
    ]);
  });
  return row;
}

// ------------------------------------------------------------------ toolbar & filters

function chip(label: string, value: string | undefined, tip: string, onclick: (el: HTMLElement) => void, onclear?: () => void): HTMLElement {
  const el = h('button', { class: 'chip' + (value ? ' active' : ''), 'data-tip': tip }, h('span', { class: 'chip-label' }, label + (value ? ':' : '')), value ? h('b', null, value) : null, icon('chevron-down', 'dim'));
  el.addEventListener('click', () => onclick(el));
  if (value && onclear) {
    const x = h('span', { class: 'chip-x', role: 'button', 'aria-label': t('Clear filter') }, icon('close'));
    x.addEventListener('click', e => {
      e.stopPropagation();
      onclear();
    });
    el.append(x);
  }
  return el;
}

function renderToolbar(): void {
  if (!toolbar) return;
  const filters = toolbar.querySelector('.filters') as HTMLElement;
  clear(filters);
  const branchValue = filter.refs?.length ? filter.refs.join(', ') : undefined;
  filters.append(
    chip(t('Branch'), branchValue, t('Branch filter\nShow only commits that belong to one branch. Tip: click a branch in the list on the left.'), el => {
      const items: MenuItem[] = [{ label: t('All branches'), checked: !filter.refs?.length, run: () => setFilter({ ...filter, refs: undefined }) }, { separator: true }];
      const seen = new Set<string>();
      for (const id in refs) {
        for (const r of refs[id]) {
          if (r.kind !== 'head' || seen.has(r.name) || seen.size > 30) continue;
          seen.add(r.name);
          items.push({ label: r.name, icon: 'git-branch', checked: filter.refs?.includes(r.name) ?? false, run: () => setFilter({ ...filter, refs: [r.name] }) });
        }
      }
      menuBelow(el, items);
    }, () => setFilter({ ...filter, refs: undefined })),
    chip(t('Author'), filter.author, t('Author filter\nShow only commits made by one person.'), el => {
      const counts = new Map<string, number>();
      for (const c of rows) counts.set(c[2], (counts.get(c[2]) ?? 0) + 1);
      const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 15);
      const items: MenuItem[] = [{ label: t('All authors'), checked: !filter.author, run: () => setFilter({ ...filter, author: undefined }) }, { separator: true }];
      for (const [name, n] of top) items.push({ label: name, note: String(n), checked: filter.author === name, run: () => setFilter({ ...filter, author: name }) });
      menuBelow(el, items);
    }, () => setFilter({ ...filter, author: undefined })),
    chip(t('Date'), filter.days ? dateLabel(filter.days) : undefined, t('Date filter\nShow only recent commits.'), el => {
      const opt = (days: number | undefined, label: string): MenuItem => ({ label, checked: filter.days === days, run: () => setFilter({ ...filter, days }) });
      menuBelow(el, [opt(undefined, t('Any time')), { separator: true }, opt(1, dateLabel(1)), opt(7, dateLabel(7)), opt(30, dateLabel(30)), opt(365, dateLabel(365))]);
    }, () => setFilter({ ...filter, days: undefined })),
  );
  if (multi()) {
    const value = filter.repos?.length ? filter.repos.map(i => repos[i]?.name).join(', ') : undefined;
    filters.append(
      chip(t('Repository'), value, t('Repository filter\nThe log shows commits of all repositories together. Pick one to focus on it.'), el => {
        const items: MenuItem[] = [{ label: t('All repositories'), checked: !filter.repos?.length, run: () => setFilter({ ...filter, repos: undefined }) }, { separator: true }];
        for (const r of repos) {
          const onNow = filter.repos?.includes(r.id) ?? false;
          items.push({
            label: r.name,
            note: heads[r.id]?.head ?? '',
            checked: onNow,
            run: () => {
              const set = new Set(filter.repos ?? []);
              if (onNow) set.delete(r.id);
              else set.add(r.id);
              setFilter({ ...filter, repos: set.size ? [...set].sort() : undefined });
            },
          });
        }
        menuBelow(el, items);
      }, () => setFilter({ ...filter, repos: undefined })),
    );
  }
  if (filter.path) {
    const name = filter.path.split(/[\\/]/).pop() ?? filter.path;
    const range = filter.lines ? (filter.lines[0] === filter.lines[1] ? t('line {0}', filter.lines[0]) : t('lines {0}–{1}', filter.lines[0], filter.lines[1])) : '';
    filters.append(chip(t('History of'), range ? `${name}, ${range}` : name, range ? filter.path + '\n' + t('Only the commits that changed these lines. The numbers are those of the last commit.') : filter.path, () => undefined, () => setFilter({ ...filter, path: undefined, lines: undefined })));
  }
}

function dateLabel(days: number): string {
  return days === 1 ? t('Last 24 hours') : days === 7 ? t('Last 7 days') : days === 30 ? t('Last 30 days') : t('Last year');
}

// ------------------------------------------------------------------ branches pane

interface TNode {
  key: string;
  label: string;
  icon: string;
  children?: () => TNode[];
  ref?: Ref;
  repo?: number;
  badge?: string;
  cls?: string;
  tip?: string;
  count?: number;
}

function folderize(list: Ref[], repo: number, prefix: string, strip: number): TNode[] {
  // Groups "feature/login" style names into folders.
  const folders = new Map<string, Ref[]>();
  const leaves: TNode[] = [];
  for (const r of list) {
    const rest = r.name.slice(strip);
    const slash = rest.indexOf('/');
    if (slash > 0) {
      const f = rest.slice(0, slash);
      const arr = folders.get(f);
      if (arr) arr.push(r);
      else folders.set(f, [r]);
    } else {
      leaves.push(refNode(r, repo, rest));
    }
  }
  const out: TNode[] = [];
  for (const [f, arr] of folders) {
    out.push({ key: `${prefix}/${f}`, label: f, icon: 'folder', count: arr.length, children: () => folderize(arr, repo, `${prefix}/${f}`, strip + f.length + 1) });
  }
  return [...leaves.filter(l => l.ref?.current), ...out, ...leaves.filter(l => !l.ref?.current)];
}

function refNode(r: Ref, repo: number, label = r.name): TNode {
  let badge = '';
  if (r.kind === 'head') {
    if (r.gone) badge = '✗';
    else badge = (r.ahead ? '↑' + r.ahead : '') + (r.behind ? ' ↓' + r.behind : '');
  }
  const kind = r.kind === 'tag' ? t('Tag') : r.kind === 'remote' ? t('Branch on the server') : r.current ? t('Current branch (you are here)') : t('Local branch');
  return {
    key: `${repo}:${r.full}`,
    label,
    icon: r.kind === 'tag' ? 'tag' : r.current ? 'star-full' : r.kind === 'remote' ? 'cloud' : 'git-branch',
    ref: r,
    repo,
    badge: badge.trim(),
    cls: r.current ? 'current' : '',
    tip: `${kind}: ${r.name}\n${t('Click — show only its commits. Double-click — checkout. Right-click — all actions.')}` + (badge.trim() ? '\n' + t('↑ commits to push, ↓ commits to get from the server.') : ''),
  };
}

function repoNodes(id: number): TNode[] {
  const list = refs[id] ?? [];
  const local = list.filter(r => r.kind === 'head');
  const remote = list.filter(r => r.kind === 'remote');
  const tags = list.filter(r => r.kind === 'tag');
  const out: TNode[] = [];
  if (local.length) out.push({ key: `${id}/local`, label: t('Local'), icon: 'device-desktop', count: local.length, tip: t('Local branches\nBranches that exist on this computer. You work and commit in them.'), children: () => folderize(local, id, `${id}/local`, 0) });
  if (remote.length) out.push({ key: `${id}/remote`, label: t('Remote'), icon: 'cloud', count: remote.length, tip: t('Remote branches\nCopies of the branches on the server, as of the last Fetch or Update. You cannot commit to them directly: checkout creates a local branch.'), children: () => folderize(remote, id, `${id}/remote`, 0) });
  if (tags.length) out.push({ key: `${id}/tags`, label: t('Tags'), icon: 'tag', count: tags.length, tip: t('Tags\nPermanent names for specific commits, usually versions (v1.0).'), children: () => [...tags].reverse().slice(0, 500).map(r => refNode(r, id)) });
  return out;
}

function isFiltered(n: TNode): boolean {
  if (!n.ref || !filter.refs?.includes(n.ref.name)) return false;
  return !filter.repos?.length || filter.repos.includes(n.repo!);
}

function renderNode(n: TNode, depth: number, into: HTMLElement): void {
  const hasKids = !!n.children;
  const open = hasKids && expanded.has(n.key);
  const row = h(
    'div',
    { class: 'tnode ' + (n.cls ?? '') + (isFiltered(n) ? ' sel' : ''), 'data-tip': n.tip, tabIndex: 0, role: 'treeitem', 'aria-expanded': hasKids ? String(open) : undefined },
    hasKids ? icon(open ? 'chevron-down' : 'chevron-right', 'twist') : h('span', { class: 'twist' }),
    icon(n.icon),
    h('span', { class: 'tlabel' }, n.label),
    n.badge ? h('span', { class: 'tbadge' }, n.badge) : null,
    n.count !== undefined ? h('span', { class: 'tcount' }, String(n.count)) : null,
  );
  row.style.paddingLeft = 6 + depth * 12 + 'px';
  const activate = () => {
    if (hasKids) {
      if (open) expanded.delete(n.key);
      else expanded.add(n.key);
      setState('expanded', [...expanded]);
      renderBranches();
    } else if (n.ref) {
      const same = isFiltered(n);
      setFilter({ ...filter, refs: same ? undefined : [n.ref.name], repos: same || !multi() ? filter.repos : [n.repo!] });
    }
  };
  row.addEventListener('click', activate);
  row.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') activate();
    else if (e.key === 'ArrowDown') (row.nextElementSibling as HTMLElement | null)?.focus();
    else if (e.key === 'ArrowUp') (row.previousElementSibling as HTMLElement | null)?.focus();
    else return;
    e.preventDefault();
  });
  if (n.ref) {
    row.addEventListener('dblclick', () => action('checkout', { repo: n.repo, ref: n.ref!.name }));
    row.addEventListener('contextmenu', e => {
      e.preventDefault();
      void refMenuAt(e.clientX, e.clientY, n.repo!, n.ref!.name);
    });
  }
  into.append(row);
  if (open) for (const c of n.children!()) renderNode(c, depth + 1, into);
}

function renderBranches(): void {
  if (!branchTree) return;
  clear(branchTree);
  const q = branchQuery.trim().toLowerCase();
  if (q) {
    let n = 0;
    for (const r of repos) {
      for (const ref of refs[r.id] ?? []) {
        if (ref.kind === 'stash' || !ref.name.toLowerCase().includes(q) || n++ > 300) continue;
        const node = refNode(ref, r.id);
        if (multi()) node.badge = r.name;
        renderNode(node, 0, branchTree);
      }
    }
    if (!n) branchTree.append(h('div', { class: 'dim pad' }, t('Nothing found')));
    return;
  }
  const all = h('div', { class: 'tnode' + (!filter.refs?.length ? ' sel' : ''), tabIndex: 0, 'data-tip': t('All branches\nShow the commits of every branch together.') }, h('span', { class: 'twist' }), icon('git-merge'), h('span', { class: 'tlabel' }, t('All branches')));
  all.style.paddingLeft = '6px';
  all.addEventListener('click', () => setFilter({ ...filter, refs: undefined }));
  branchTree.append(all);
  if (multi()) {
    for (const r of repos) {
      const hd = heads[r.id];
      const node: TNode = {
        key: `repo/${r.id}`,
        label: r.name,
        icon: 'repo',
        cls: 'trepo rc' + (r.color % 8),
        badge: (hd?.head ?? t('detached')) + (hd?.ahead ? ' ↑' + hd.ahead : '') + (hd?.behind ? ' ↓' + hd.behind : ''),
        tip: `${r.name}\n${r.rel || r.root}`,
        children: () => repoNodes(r.id),
      };
      renderNode(node, 0, branchTree);
    }
  } else if (repos[0]) {
    for (const n of repoNodes(repos[0].id)) renderNode(n, 0, branchTree);
  }
}

// ------------------------------------------------------------------ dialog overlay

/** Takes the dialog on screen away without an answer: the host shows another one, here or in its own tab. */
let retireDialog: (() => void) | undefined;

function showDialog(id: number, spec: DialogSpec): void {
  closeMenu();
  retireDialog?.();
  const overlay = h('div', { class: 'overlay' });
  document.body.append(overlay);
  const prevFocus = document.activeElement as HTMLElement | null;
  const close = () => {
    overlay.remove();
    if (retireDialog === retire) retireDialog = undefined;
  };
  const stopKeys = mountDialog(
    overlay,
    spec,
    result => {
      close();
      prevFocus?.focus?.();
      void call('dialogResult', { id, result });
    },
    op => action('guide', { ref: op }),
  );
  const retire = () => {
    stopKeys();
    close();
  };
  retireDialog = retire;
  overlay.addEventListener('mousedown', e => {
    if (e.target === overlay) (overlay.querySelector('.dlg-foot .btn:not(.primary):not(.link)') as HTMLElement | null)?.click();
  });
}

// ------------------------------------------------------------------ mount

function applyInit(init: LogInit): void {
  repos = init.repos;
  refs = init.refs;
  heads = init.heads;
  showTips = init.showTips;
  void call<Record<number, WebRepo>>('servers').then(s => {
    servers = s ?? {};
    if (details) renderDetails();
  }, () => undefined);
  setOps(init.ops, init.showTips);
  filter = init.filter ?? {};
  pendingSelect = init.select;
  if (!getState<boolean>('expandedInit', false)) {
    // First run: open the local branches (and every repository node).
    for (const r of repos) {
      expanded.add(`repo/${r.id}`);
      expanded.add(`${r.id}/local`);
    }
    setState('expandedInit', true);
    setState('expanded', [...expanded]);
  }
  document.body.classList.toggle('multi', multi());
  rebuildLabels();
  renderToolbar();
  renderBranches();
  void reload();
}

export function mountLog(root: HTMLElement): void {
  readPalette();
  new MutationObserver(() => {
    readPalette();
    draw();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // toolbar
  searchInput = h('input', { type: 'text', class: 'search', placeholder: t('Search: text or commit ID'), spellcheck: false, 'aria-label': t('Search commits') });
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  searchInput.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(applySearch, searchCode ? 600 : 350);
  });
  searchCode = getState<boolean>('searchCode', false) || !!filter.code;
  searchMode = h('button', { class: 'search-mode', 'aria-label': t('Search in changed code'), onclick: () => {
    searchCode = !searchCode;
    setState('searchCode', searchCode);
    applySearch();
    searchInput.focus();
  } }, icon('code'));
  syncSearchMode();
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Escape' && searchInput.value) {
      searchInput.value = '';
      setFilter({ ...filter, text: undefined, code: undefined });
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      list.el.focus();
      if (focus < 0) select(0, 'single');
    }
  });
  const toggle = (name: 'branches' | 'details', pane: () => HTMLElement) => () => {
    const hidden = !pane().classList.contains('hidden');
    pane().classList.toggle('hidden', hidden);
    (pane().nextElementSibling?.classList.contains('splitter') ? pane().nextElementSibling : pane().previousElementSibling)?.classList.toggle('hidden', hidden);
    setState('hide.' + name, hidden);
    draw();
  };
  toolbar = h(
    'div',
    { class: 'toolbar' },
    button({ icon: 'layout-sidebar-left', tip: t('Branches panel\nShow or hide the list of branches.'), onclick: toggle('branches', () => branchesPane) }),
    h('div', { class: 'search-wrap' }, icon('search'), searchInput, searchMode),
    h('div', { class: 'filters' }),
    h('span', { class: 'spacer' }),
    button({ icon: 'cloud-download', op: 'fetch', onclick: () => action('fetch') }),
    button({ icon: 'repo-pull', label: t('Update'), op: 'updateMerge', onclick: () => action('update') }),
    button({ icon: 'repo-push', label: t('Push'), op: 'push', onclick: () => action('push') }),
    button({ icon: 'refresh', tip: t('Refresh\nRe-read the repository. Normally MegaGit notices changes by itself.'), onclick: () => call('refresh').then(() => reload(true)) }),
    button({ icon: 'layout-sidebar-right', tip: t('Details panel\nShow or hide the details of the selected commit.'), onclick: toggle('details', () => detailsPane) }),
    button({ icon: 'question', tip: t('Guide\n"I want to…" recipes and explanations of every Git operation, with pictures.'), onclick: () => action('guide') }),
  );

  // branches pane
  const branchSearch = h('input', { type: 'text', class: 'search', placeholder: t('Find branch or tag'), spellcheck: false });
  branchSearch.addEventListener('input', () => {
    branchQuery = branchSearch.value;
    renderBranches();
  });
  branchTree = h('div', { class: 'tree', role: 'tree' });
  branchesPane = h('div', { class: 'pane branches' }, h('div', { class: 'search-wrap' }, icon('search'), branchSearch), branchTree);
  branchesPane.style.width = getState('w.branches', 210) + 'px';

  // commits
  list = new VList(ROW, renderRow, 'commits');
  canvas = h('canvas', { class: 'graph' });
  ctx = canvas.getContext('2d')!;
  list.el.prepend(h('div', { class: 'graph-holder' }, canvas));
  list.onScroll = () => {
    draw();
    if (!done && !loading && list.last > rows.length - 300) void loadMore();
  };
  list.el.addEventListener('click', e => {
    const pill = (e.target as HTMLElement).closest<HTMLElement>('.ref[data-ref]');
    if (pill) {
      e.stopPropagation();
      void refMenuAt(e.clientX, e.clientY, +pill.dataset.repo!, pill.dataset.ref!);
      return;
    }
    const i = list.indexOf(e);
    if (i >= 0) select(i, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single');
  });
  list.el.addEventListener('dblclick', e => {
    const i = list.indexOf(e);
    if (i >= 0) void call('diffAll', { repo: rows[i][7], hash: rows[i][0] });
  });
  list.el.addEventListener('contextmenu', e => {
    e.preventDefault();
    const pill = (e.target as HTMLElement).closest<HTMLElement>('.ref[data-ref]');
    if (pill) return void refMenuAt(e.clientX, e.clientY, +pill.dataset.repo!, pill.dataset.ref!);
    const i = list.indexOf(e);
    if (i < 0) return;
    if (!selected.has(i)) select(i, 'single');
    else if (focus !== i) {
      const old = focus;
      focus = i;
      list.refreshRow(old);
      list.refreshRow(i);
    }
    commitMenu(e.clientX, e.clientY);
  });
  list.el.addEventListener('keydown', e => {
    const mode = e.shiftKey ? 'range' : 'single';
    const cur = focus < 0 ? -1 : focus;
    if (e.key === 'ArrowDown') select(Math.min(rows.length - 1, cur + 1), mode);
    else if (e.key === 'ArrowUp') select(Math.max(0, cur - 1), mode);
    else if (e.key === 'PageDown') select(Math.min(rows.length - 1, cur + list.pageSize()), mode);
    else if (e.key === 'PageUp') select(Math.max(0, cur - list.pageSize()), mode);
    else if (e.key === 'Home') select(0, mode);
    else if (e.key === 'End') select(rows.length - 1, mode);
    else if (e.key === 'Enter' && rows[focus]) void call('diffAll', { repo: rows[focus][7], hash: rows[focus][0] });
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selected.size) {
      const sel = selectedHashes();
      if (sel) void action('copyHash', sel);
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const r = list.el.getBoundingClientRect();
      commitMenu(r.left + 120, r.top + (focus * ROW - list.el.scrollTop) + ROW);
    } else if (e.key === 'ArrowRight') (detailsPane.querySelector('.file') as HTMLElement | null)?.focus();
    else return;
    e.preventDefault();
  });
  const header = h('div', { class: 'commits-head' }, h('div', { class: 'c-subj' }, t('Commit')), h('div', { class: 'c-repo' }, t('Repository')), h('div', { class: 'c-author' }, t('Author')), h('div', { class: 'c-date' }, t('Date')));
  emptyBox = h('div', { class: 'empty hidden' });
  statusLine = h('div', { class: 'status-line' });
  commitsPane = h('div', { class: 'pane commits-pane' }, header, list.el, emptyBox, statusLine);

  // details
  detailsPane = h('div', { class: 'pane details' });
  detailsPane.style.width = getState('w.details', 340) + 'px';

  const s1 = splitter(branchesPane, 'before', 120, w => {
    setState('w.branches', Math.round(w));
    draw();
  });
  const s2 = splitter(detailsPane, 'after', 180, w => {
    setState('w.details', Math.round(w));
    draw();
  });
  if (getState('hide.branches', false)) {
    branchesPane.classList.add('hidden');
    s1.classList.add('hidden');
  }
  if (getState('hide.details', false)) {
    detailsPane.classList.add('hidden');
    s2.classList.add('hidden');
  }
  root.className = 'log';
  root.append(toolbar, h('div', { class: 'log-body' }, branchesPane, s1, commitsPane, s2, detailsPane));
  renderDetails();

  on<LogInit>('init', applyInit);
  on<{ repo: number; refs: Ref[]; head: RepoHead }>('refs', d => {
    const oldHead = heads[d.repo]?.oid;
    const changed = JSON.stringify((refs[d.repo] ?? []).map(r => r.full + r.hash)) !== JSON.stringify(d.refs.map(r => r.full + r.hash)) || oldHead !== d.head.oid;
    refs[d.repo] = d.refs;
    heads[d.repo] = d.head;
    rebuildLabels();
    renderBranches();
    if (changed) void reload(true);
    else {
      list.refresh();
      draw();
    }
  });
  on<{ filter: LogFilter; select?: { repo: number; hash: string } }>('filter', d => {
    pendingSelect = d.select;
    setFilter(d.filter ?? {});
  });
  on<{ id: number; spec: DialogSpec }>('dialog', d => showDialog(d.id, d.spec));
  on('dialogGone', () => retireDialog?.());
  on('focusSearch', () => searchInput.focus());
  // Tell the host how much room there is: preview dialogs open here only when they fit.
  let vpTimer: ReturnType<typeof setTimeout> | undefined;
  const viewport = () => void call('viewport', { w: window.innerWidth, h: window.innerHeight });
  window.addEventListener('resize', () => {
    if (vpTimer) clearTimeout(vpTimer);
    vpTimer = setTimeout(viewport, 200);
  });
  viewport();
  void callInit<LogInit>().then(applyInit);
}
