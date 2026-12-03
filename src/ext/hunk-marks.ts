// Partial commit in the diff editor: the changes ticked in the Commit view are marked in the diff itself
// (a blue bar along the lines and a tick box in the margin), so it is visible what goes into the next commit.
import * as vscode from 'vscode';
import { App } from '../core/app';
import { fileHunks, tickedLines } from '../core/git/hunks';
import { Repo } from '../core/git/repo';
import { t } from '../core/i18n';
import { debounce } from '../core/util';
import { SCHEME } from './content';

interface Target {
  repo: Repo;
  path: string;
  /** Which side of the diff the document is: the file being edited or the last commit. */
  side: 'working' | 'head';
}

/** Returns a function that reports the marks shown right now (diagnostics). */
export function registerHunkMarks(ctx: vscode.ExtensionContext, app: App): () => { file: string; side: string; lines: [number, number][] }[] {
  const BLUE = '#2f81f7';
  const bar = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid',
    borderWidth: '0 0 0 3px',
    borderColor: BLUE,
    overviewRulerColor: BLUE,
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  const box = vscode.window.createTextEditorDecorationType({
    gutterIconPath: vscode.Uri.joinPath(ctx.extensionUri, 'media', 'hunk-on.svg'),
    gutterIconSize: 'contain',
  });
  const marked = new Map<vscode.TextEditor, { side: string; lines: [number, number][] }>();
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

  /** Documents shown in a diff editor right now: the marks belong to the diff, not to ordinary editing. */
  function inDiff(): Set<string> {
    const uris = new Set<string>();
    for (const group of vscode.window.tabGroups.all) {
      const input = group.activeTab?.input;
      if (input instanceof vscode.TabInputTextDiff) uris.add(input.original.toString()).add(input.modified.toString());
    }
    return uris;
  }

  function clear(editor: vscode.TextEditor): void {
    if (!marked.delete(editor)) return;
    editor.setDecorations(bar, []);
    editor.setDecorations(box, []);
  }

  async function refresh(): Promise<void> {
    const id = ++run;
    const editors = vscode.window.visibleTextEditors;
    for (const e of [...marked.keys()]) if (!editors.includes(e)) marked.delete(e);
    const diffs = inDiff();
    const jobs = new Map<string, ReturnType<typeof fileHunks>>();
    await Promise.all(
      editors.map(async editor => {
        const doc = editor.document;
        // Unsaved text has other line numbers than the file Git sees: the marks come back after saving.
        const tg = diffs.has(doc.uri.toString()) && !doc.isDirty ? target(doc.uri) : undefined;
        // Only files with something ticked (index status letter) need a look.
        const file = tg?.repo.status?.files.find(f => f.kind === 'tracked' && f.x !== '.' && (f.path === tg.path || f.orig === tg.path));
        if (!tg || !file) return clear(editor);
        const key = tg.repo.id + '\n' + tg.path;
        let job = jobs.get(key);
        if (!job) jobs.set(key, (job = fileHunks(tg.repo, tg.path).catch(() => [])));
        const lines = tickedLines(await job, tg.side, doc.lineCount);
        // A newer refresh has started, or the editor is gone, while Git was answering.
        if (id !== run || !vscode.window.visibleTextEditors.includes(editor)) return;
        if (!lines.length) return clear(editor);
        const hover = new vscode.MarkdownString(t('**Ticked**: this change goes into the next commit. To leave it for later, untick it in the Commit view.'));
        marked.set(editor, { side: tg.side, lines });
        editor.setDecorations(bar, lines.map(([a, b]) => new vscode.Range(a, 0, b, 0)));
        // The explanation appears over the first line of a block only: it must not get in the way of reading the code.
        editor.setDecorations(box, lines.map(([a]) => ({ range: doc.lineAt(a).range, hoverMessage: hover })));
      }),
    );
  }

  const schedule = debounce(() => void refresh().catch(() => undefined), 80);

  ctx.subscriptions.push(
    bar,
    box,
    { dispose: app.repos.onStatus.on(schedule) },
    { dispose: app.repos.onRepos.on(schedule) },
    vscode.window.onDidChangeVisibleTextEditors(schedule),
    vscode.window.tabGroups.onDidChangeTabs(schedule),
    vscode.workspace.onDidSaveTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument(e => {
      // Line numbers shift while typing, so the marks are hidden until the file is saved.
      if (!e.contentChanges.length) return;
      for (const editor of vscode.window.visibleTextEditors) if (editor.document === e.document) clear(editor);
    }),
  );
  schedule();
  return () => [...marked].map(([e, m]) => ({ file: e.document.uri.path, ...m }));
}
