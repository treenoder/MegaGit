// Partial commit in the diff editor. Every block of changes gets a tick box in the margin:
// a ticked block (it goes into the next commit) also gets a blue bar along its lines.
// The editor margin cannot be clicked by an extension, so a block is ticked from the hint over its first line,
// from the menu of the line number, from the editor menu or with a key — all of them run megagit.toggleHunkAt.
import * as vscode from 'vscode';
import { App } from '../core/app';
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
}

export const TOGGLE_COMMAND = 'megagit.toggleHunkAt';
const KEY = process.platform === 'darwin' ? '⌃⌥X' : 'Alt+X';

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
  const box = (file: string) => vscode.window.createTextEditorDecorationType({ gutterIconPath: vscode.Uri.joinPath(ctx.extensionUri, 'media', file), gutterIconSize: 'contain' });
  const boxOn = box('hunk-on.svg');
  const boxOff = box('hunk-off.svg');
  const marked = new Map<vscode.TextEditor, Marks>();
  let run = 0;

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
    md.appendMarkdown('\n\n' + t('Also: right-click the line number, or press {0} with the cursor on the change.', KEY));
    return md;
  }

  function show(editor: vscode.TextEditor, m: Marks): void {
    const doc = editor.document;
    marked.set(editor, m);
    editor.setDecorations(bar, m.blocks.filter(b => b.staged && b.own).map(b => new vscode.Range(b.first, 0, b.last, 0)));
    // A line holds one box: where a ticked block was edited again, the newer (unticked) edit is the one to decide about.
    const taken = new Set(m.blocks.filter(b => !b.staged).map(b => b.first));
    // The hint appears over the first line of a block only: it must not get in the way of reading the code.
    const boxes = (on: boolean) => m.blocks.filter(b => b.staged === on && !(on && taken.has(b.first))).map(b => ({ range: doc.lineAt(b.first).range, hoverMessage: hint(m, b) }));
    editor.setDecorations(boxOn, boxes(true));
    editor.setDecorations(boxOff, boxes(false));
  }

  function context(): void {
    const m = vscode.window.activeTextEditor && marked.get(vscode.window.activeTextEditor);
    void vscode.commands.executeCommand('setContext', 'megagit.diffBlocks', !!m?.canToggle && m.blocks.length > 0);
  }

  async function refresh(): Promise<void> {
    const id = ++run;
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
        // A newer refresh has started, or the editor is gone, while Git was answering.
        if (id !== run || !vscode.window.visibleTextEditors.includes(editor)) return;
        if (!blocks.length) return clear(editor);
        show(editor, { ...tg, blocks, canToggle });
      }),
    );
    if (id === run) context();
  }

  const schedule = debounce(() => void refresh().catch(() => undefined), 80);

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
    try {
      if (!(await toggleHunk(repo, path, block))) app.host.notify('info', t('This change is no longer there: the file has changed. The marks are refreshed.'));
    } catch (e) {
      app.fail(e, repo);
    }
    await app.repos.refreshNow(repo, false);
  }

  ctx.subscriptions.push(
    bar,
    boxOn,
    boxOff,
    vscode.commands.registerCommand(TOGGLE_COMMAND, toggleAt),
    { dispose: app.repos.onStatus.on(schedule) },
    { dispose: app.repos.onRepos.on(schedule) },
    vscode.window.onDidChangeVisibleTextEditors(schedule),
    vscode.window.onDidChangeActiveTextEditor(context),
    vscode.window.tabGroups.onDidChangeTabs(schedule),
    vscode.workspace.onDidSaveTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument(e => {
      // Line numbers shift while typing, so the marks are hidden until the file is saved.
      if (!e.contentChanges.length) return;
      for (const editor of vscode.window.visibleTextEditors) if (editor.document === e.document) clear(editor);
      context();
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
