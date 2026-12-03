// Partial commit in the diff editor. Every block of changes gets a tick box at the start of its first line:
// a ticked block (it goes into the next commit) also gets a blue bar along its lines.
// The box is drawn in the text, not in the margin: an extension is not told about clicks in the margin, while a
// click on the box puts the cursor at the start of that line, and that is what ticks the block. A block is also
// ticked with a click on the line number, from the hint over its first line, from the menu of the line number,
// from the editor menu or with a key — all of them end in megagit.toggleHunkAt.
import * as vscode from 'vscode';
import { App, TickEvent } from '../core/app';
import { HunkBlock, fileHunks, hunkBlocks, toggleHunk } from '../core/git/hunks';
import { Repo } from '../core/git/repo';
import { FileChange } from '../core/git/types';
import { t } from '../core/i18n';
import { debounce } from '../core/util';
import { SCHEME } from './content';

interface Target {
  repo: Repo;
  path: string;
  /** Which side of the diff the document is: the file being edited or the last commit. */
  side: 'working' | 'head';
}

interface Marks extends Target {
  blocks: HunkBlock[];
  /** The file can be committed in parts (it is modified, not new, deleted or renamed). */
  canToggle: boolean;
  /** What is drawn, to leave the editor alone when nothing changed. */
  drawn?: string;
  /** Line → the block whose tick box is drawn on it. */
  boxAt?: Map<number, HunkBlock>;
}

export const TOGGLE_COMMAND = 'megagit.toggleHunkAt';
const KEY = process.platform === 'darwin' ? '⌃⌥X' : 'Alt+X';
/** Selection changes closer together than this belong to one gesture (a double click, a drag). */
const GESTURE_MS = 600;
/** A click on a tick box is taken after this long, when it has not turned into a drag or a double click. */
const SETTLE_MS = 120;

/** The same rule as in the Commit view: only a modified file opens into blocks. */
const canSplit = (f: FileChange) => f.kind === 'tracked' && !f.orig && (f.x === 'M' || f.y === 'M');

/** Returns a function that reports the marks shown right now (diagnostics). */
export function registerHunkMarks(ctx: vscode.ExtensionContext, app: App): () => { file: string; side: string; lines: [number, number][]; boxes: [number, boolean][] }[] {
  const BLUE = '#2f81f7';
  const bar = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid',
    borderWidth: '0 0 0 3px',
    borderColor: BLUE,
    overviewRulerColor: BLUE,
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  const box = (file: string) =>
    vscode.window.createTextEditorDecorationType({
      // The text after "none" goes into the style of the box as it is: the pointer says the box can be clicked.
      before: { contentIconPath: vscode.Uri.joinPath(ctx.extensionUri, 'media', file), margin: '0 0.5em 0 0', textDecoration: 'none; cursor: pointer; vertical-align: -1px' },
      rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
  const boxOn = box('hunk-on.svg');
  const boxOff = box('hunk-off.svg');
  const marked = new Map<vscode.TextEditor, Marks>();
  /** Where the cursor was before the last click: a click on a box does not move it. */
  const lastSel = new WeakMap<vscode.TextEditor, readonly vscode.Selection[]>();
  /** Editors where the user has moved the cursor. */
  const touched = new WeakSet<vscode.TextEditor>();
  /** Repositories where a tick is on its way to git: their marks already show the result and wait for git to confirm it. */
  const ticking = new Map<string, number>();
  /** Grows with every tick: what was read from git before it is out of date. */
  let epoch = 0;
  let running = false;
  let again = false;

  function target(uri: vscode.Uri): Target | undefined {
    if (uri.scheme === 'file') {
      const repo = app.repos.forPath(uri.fsPath);
      const path = repo?.rel(uri.fsPath);
      return repo && path ? { repo, path, side: 'working' } : undefined;
    }
    if (uri.scheme !== SCHEME) return undefined;
    try {
      const q = JSON.parse(uri.query) as { repo: string; ref: string; path: string };
      const repo = q.ref === 'HEAD' ? app.repos.repos.find(r => r.root === q.repo) : undefined;
      return repo ? { repo, path: q.path, side: 'head' } : undefined;
    } catch {
      return undefined;
    }
  }

  /** Documents shown in a diff editor right now (the marks belong to the diff, not to ordinary editing): modified → original. */
  function inDiff(): Map<string, string | undefined> {
    const uris = new Map<string, string | undefined>();
    for (const group of vscode.window.tabGroups.all) {
      const input = group.activeTab?.input;
      if (!(input instanceof vscode.TabInputTextDiff)) continue;
      uris.set(input.original.toString(), undefined);
      uris.set(input.modified.toString(), input.original.toString());
    }
    return uris;
  }

  function clear(editor: vscode.TextEditor): void {
    if (!marked.delete(editor)) return;
    for (const type of [bar, boxOn, boxOff]) editor.setDecorations(type, []);
  }

  function hint(m: Marks, b: HunkBlock): vscode.MarkdownString {
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = { enabledCommands: [TOGGLE_COMMAND] };
    if (!m.canToggle) return md.appendMarkdown(t('**Ticked**: this change goes into the next commit. To leave it for later, untick it in the Commit view.'));
    const link = (label: string) => `[${label}](command:${TOGGLE_COMMAND}?${encodeURIComponent(JSON.stringify([{ repo: m.repo.id, path: m.path, staged: b.staged, range: b.range }]))})`;
    if (!b.own) md.appendMarkdown(t('Lines were removed just above this line.') + ' ');
    md.appendMarkdown(
      b.staged
        ? t('**Ticked**: this change goes into the next commit.') + ' ' + link('$(close) ' + t('Untick'))
        : t('**Not ticked**: this change stays out of the next commit.') + ' ' + link('$(check) ' + t('Tick')),
    );
    md.appendMarkdown('\n\n' + t('Also: click the box at the start of this line, or press {0} with the cursor on the change.', KEY));
    return md;
  }

  function show(editor: vscode.TextEditor, m: Marks): void {
    const doc = editor.document;
    // A line holds one box: where a ticked block was edited again, the newer (unticked) edit is the one to decide about.
    const boxAt = new Map<number, HunkBlock>();
    for (const b of [...m.blocks.filter(b => !b.staged), ...m.blocks.filter(b => b.staged)]) {
      const line = boxLine(doc, b);
      if (line >= 0 && !boxAt.has(line)) boxAt.set(line, b);
    }
    const drawn = JSON.stringify([m.canToggle, m.blocks, [...boxAt.keys()]]);
    const same = marked.get(editor)?.drawn === drawn;
    marked.set(editor, { ...m, drawn, boxAt });
    const sels = editor.selections;
    if (!lastSel.has(editor)) lastSel.set(editor, sels);
    // A cursor nobody has moved yet may stand where a box is, and a click there would change nothing.
    const parked = touched.has(editor) ? sels : park(editor, sels);
    if (parked !== sels) editor.selections = [...parked];
    // Drawing the same marks again would make an open hint flicker.
    if (same) return;
    editor.setDecorations(bar, m.blocks.filter(b => b.staged && b.own).map(b => new vscode.Range(b.first, 0, b.last, 0)));
    // The hint appears over the line of the box only: it must not get in the way of reading the code.
    const boxes = (on: boolean) => [...boxAt].filter(([, b]) => b.staged === on).map(([line, b]) => ({ range: doc.lineAt(line).range, hoverMessage: hint(m, b) }));
    editor.setDecorations(boxOn, boxes(true));
    editor.setDecorations(boxOff, boxes(false));
  }

  /**
   * The line that carries the box of a block: its first line with text. On an empty line a click anywhere puts the
   * cursor where the box is, so a click on the box could not be told from a click on the line.
   */
  function boxLine(doc: vscode.TextDocument, b: HunkBlock): number {
    if (b.first >= doc.lineCount) return -1;
    const last = Math.min(b.last, doc.lineCount - 1);
    for (let line = b.first; line <= last; line++) if (doc.lineAt(line).text.length) return line;
    return b.first;
  }

  /** A click on a box is seen only when it moves the cursor: the cursor is never left at the start of a line with a box. */
  function park(editor: vscode.TextEditor, sels: readonly vscode.Selection[]): readonly vscode.Selection[] {
    const s = sels[0];
    if (sels.length !== 1 || !s.isEmpty || s.start.character !== 0 || !marked.get(editor)?.boxAt?.has(s.start.line)) return sels;
    const length = editor.document.lineAt(s.start.line).text.length;
    return length ? [new vscode.Selection(s.start.line, length, s.start.line, length)] : sels;
  }

  function context(): void {
    const m = vscode.window.activeTextEditor && marked.get(vscode.window.activeTextEditor);
    void vscode.commands.executeCommand('setContext', 'megagit.diffBlocks', !!m?.canToggle && m.blocks.length > 0);
  }

  /** One look at git for every diff on screen. */
  async function pass(): Promise<void> {
    const started = epoch;
    const editors = vscode.window.visibleTextEditors;
    for (const e of [...marked.keys()]) if (!editors.includes(e)) marked.delete(e);
    const diffs = inDiff();
    const open = new Set(editors.map(e => e.document.uri.toString()));
    const jobs = new Map<string, ReturnType<typeof fileHunks>>();
    await Promise.all(
      editors.map(async editor => {
        const doc = editor.document;
        const uri = doc.uri.toString();
        // Unsaved text has other line numbers than the file Git sees: the marks come back after saving.
        const tg = diffs.has(uri) && !doc.isDirty ? target(doc.uri) : undefined;
        // A tick is on its way to git: the marks show its result already, and git is asked when it has arrived.
        if (tg && ticking.has(tg.repo.root)) return;
        const file = tg?.repo.status?.files.find(f => f.kind === 'tracked' && (f.path === tg.path || f.orig === tg.path));
        const canToggle = !!file && canSplit(file);
        // A file that cannot be split is marked only while something of it is ticked (index status letter).
        if (!tg || !file || (!canToggle && file.x === '.')) return clear(editor);
        const key = tg.repo.id + '\n' + tg.path;
        let job = jobs.get(key);
        if (!job) jobs.set(key, (job = fileHunks(tg.repo, tg.path).catch(() => [])));
        // Removed lines live in the editor of the last commit. When that one is not on screen (the diff is drawn
        // in one column), the working file marks a removal on the line below it.
        const original = diffs.get(uri);
        const anchors = tg.side === 'working' && !!original && !open.has(original);
        let blocks = hunkBlocks(await job, tg.side, doc.lineCount, anchors);
        if (!canToggle) blocks = blocks.filter(b => b.staged);
        // Something was ticked, or the editor is gone, while Git was answering: this answer is out of date.
        if (started !== epoch || ticking.has(tg.repo.root) || !vscode.window.visibleTextEditors.includes(editor) || doc.isDirty) return;
        if (!blocks.length) return clear(editor);
        show(editor, { ...tg, blocks, canToggle });
      }),
    );
  }

  /** Brings the marks up to date. Requests made while git is answering are served by one more look afterwards, never dropped. */
  async function refresh(): Promise<void> {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await pass().catch(() => undefined);
      } while (again);
    } finally {
      running = false;
    }
    context();
  }

  const schedule = debounce(() => void refresh(), 60);

  /** A tick box was clicked (here or in the Commit view): the marks change at once, git confirms later. */
  function onTick(e: TickEvent): void {
    const root = e.repo.root;
    if (e.phase === 'end') {
      const left = (ticking.get(root) ?? 1) - 1;
      if (left > 0) ticking.set(root, left);
      else ticking.delete(root);
      if (left <= 0) void refresh();
      return;
    }
    ticking.set(root, (ticking.get(root) ?? 0) + 1);
    epoch++;
    for (const [editor, m] of [...marked]) {
      if (m.repo.root !== root) continue;
      if (e.hunk) {
        if (m.path !== e.path) continue;
        const hunk = e.hunk;
        show(editor, { ...m, blocks: m.blocks.map(b => (b.range === hunk.range && b.staged === hunk.staged ? { ...b, staged: !b.staged } : b)) });
      } else if (e.paths?.some(p => p === m.path || (p.endsWith('/') && m.path.startsWith(p)))) {
        // A file that goes into the commit only as a whole has marks only while it is ticked.
        if (m.canToggle) show(editor, { ...m, blocks: m.blocks.map(b => ({ ...b, staged: !!e.on })) });
        else if (!e.on) clear(editor);
      }
    }
    context();
  }

  /** Ticks or unticks a block: from the hint (the block is given), or the one on a line of an editor. */
  async function toggleAt(arg?: unknown): Promise<void> {
    const given = arg as { repo?: number; path?: string; staged?: boolean; range?: string; uri?: vscode.Uri; lineNumber?: number } | undefined;
    let repo: Repo | undefined;
    let path = '';
    let block: { staged: boolean; range: string } | undefined;
    if (given && typeof given.range === 'string' && typeof given.repo === 'number') {
      repo = app.repos.get(given.repo);
      path = String(given.path);
      block = { staged: !!given.staged, range: given.range };
    } else {
      // The menu of a line number passes { uri, lineNumber }; the editor menu, the palette and the key use the cursor.
      const byLine = given && typeof given.lineNumber === 'number' && given.uri instanceof vscode.Uri ? given : undefined;
      const editor = byLine ? [...marked.keys()].find(e => e.document.uri.toString() === byLine.uri!.toString()) : vscode.window.activeTextEditor;
      const m = editor && marked.get(editor);
      const line = byLine ? byLine.lineNumber! - 1 : editor?.selection.active.line ?? -1;
      const here = m?.blocks.filter(b => b.first <= line && line <= b.last) ?? [];
      if (m && here.length && !m.canToggle) return app.host.notify('info', t('This file goes into the commit as a whole. Tick or untick it in the Commit view.'));
      if (!m || !here.length) return app.host.notify('info', t('Put the cursor on a changed line in a diff opened from the Commit view: this command ticks or unticks that change for the next commit.'));
      repo = m.repo;
      path = m.path;
      block = here.find(b => !b.staged) ?? here[0];
    }
    if (!repo || !block) return;
    const tick = { repo, path, hunk: { staged: block.staged, range: block.range } };
    app.onTick.fire({ phase: 'start', ...tick });
    try {
      await app.repos.ready(repo);
      if (!(await toggleHunk(repo, path, tick.hunk))) app.host.notify('info', t('This change is no longer there: the file has changed. The marks are refreshed.'));
    } catch (e) {
      app.fail(e, repo);
    }
    app.onTick.fire({ phase: 'end', ...tick });
    await app.repos.refreshNow(repo, false);
  }

  // A click on a tick box puts the cursor at the start of its line; a click on the line number selects the whole
  // line. Both tick the block, and the cursor goes back to where it was: the click was meant for the box.
  const lastMove = new WeakMap<vscode.TextEditor, number>();
  const settle = new WeakMap<vscode.TextEditor, ReturnType<typeof setTimeout>>();
  function onSelection(e: vscode.TextEditorSelectionChangeEvent): void {
    const editor = e.textEditor;
    const mouse = e.kind === vscode.TextEditorSelectionChangeKind.Mouse;
    const now = Date.now();
    const before = lastMove.get(editor) ?? 0;
    if (mouse) lastMove.set(editor, now);
    if (mouse || e.kind === vscode.TextEditorSelectionChangeKind.Keyboard) touched.add(editor);
    clearTimeout(settle.get(editor));
    const back = lastSel.get(editor);
    const m = marked.get(editor);
    const s = e.selections[0];
    const doc = editor.document;
    const line = s.start.line;
    const block = mouse && e.selections.length === 1 && m?.canToggle ? m.boxAt?.get(line) : undefined;
    const whole =
      !s.isEmpty &&
      s.start.character === 0 &&
      ((s.end.line === line + 1 && s.end.character === 0) || (s.end.line === line && line === doc.lineCount - 1 && s.end.character === doc.lineAt(line).text.length));
    const onBox = s.isEmpty && s.start.character === 0 && line < doc.lineCount && doc.lineAt(line).text.length > 0;
    if (!m || !block || !((whole && now - before >= GESTURE_MS) || onBox)) {
      lastSel.set(editor, e.selections);
      return;
    }
    const tick = (): void => {
      editor.selections = [...park(editor, back ?? [new vscode.Selection(line, 0, line, 0)])];
      void toggleAt({ repo: m.repo.id, path: m.path, staged: block.staged, range: block.range });
    };
    if (whole) return tick();
    // Pressing the button at the start of a line may begin a drag or a double click: those change the selection at once.
    settle.set(
      editor,
      setTimeout(() => {
        const cur = editor.selection;
        const still = editor.selections.length === 1 && cur.isEmpty && cur.start.line === line && cur.start.character === 0;
        if (still && marked.get(editor)?.boxAt?.get(line) === block && vscode.window.visibleTextEditors.includes(editor)) tick();
        else lastSel.set(editor, editor.selections);
      }, SETTLE_MS),
    );
  }

  ctx.subscriptions.push(
    bar,
    boxOn,
    boxOff,
    vscode.commands.registerCommand(TOGGLE_COMMAND, toggleAt),
    { dispose: app.onTick.on(onTick) },
    { dispose: app.repos.onStatus.on(schedule) },
    { dispose: app.repos.onRepos.on(schedule) },
    vscode.window.onDidChangeVisibleTextEditors(schedule),
    vscode.window.onDidChangeActiveTextEditor(context),
    vscode.window.onDidChangeTextEditorSelection(onSelection),
    vscode.window.tabGroups.onDidChangeTabs(schedule),
    vscode.workspace.onDidSaveTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument(e => {
      // Line numbers shift while typing, so the marks are hidden until the file is saved.
      if (!e.contentChanges.length) return;
      for (const editor of vscode.window.visibleTextEditors) if (editor.document === e.document) clear(editor);
      context();
      // Not typing: the file was changed on disk (by a tool, an agent, a checkout) and loaded again.
      if (!e.document.isDirty) schedule();
    }),
  );
  schedule();
  return () =>
    [...marked].map(([e, m]) => ({
      file: e.document.uri.path,
      side: m.side,
      lines: m.blocks.filter(b => b.staged && b.own).map(b => [b.first, b.last] as [number, number]),
      boxes: m.blocks.map(b => [b.first, b.staged] as [number, boolean]),
    }));
}
