// Blame in the editor:
//  - "Annotate": who changed each line last and when, in a column to the left of the code;
//  - current line: a dim note at the end of the line the cursor is on ("You, 3 days ago • Fix login").
import * as vscode from 'vscode';
import { App } from '../core/app';
import { BlameCommit, blameFile, isLocal, lineNote, parseBlame } from '../core/git/blame';
import { Repo } from '../core/git/repo';
import { t } from '../core/i18n';
import { ago } from '../core/util';

export { parseBlame };

/** Files larger than this are not blamed in the background (a slow computer should stay responsive). */
const MAX_INLINE_CHARS = 1_500_000;

function hover(repo: Repo, c: BlameCommit): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  // The text comes from commits written by anyone: only our own link may run a command.
  md.isTrusted = { enabledCommands: ['megagit.revealCommit'] };
  if (isLocal(c)) {
    md.appendText(t('You changed this line and have not committed it yet.'));
    return md;
  }
  const date = new Date(c.time * 1000);
  const plain = (s: string) => s.replace(/[\\`*_{}[\]<>()#|~$!&]/g, '\\$&');
  md.appendMarkdown(`**${plain(c.summary)}**\n\n`);
  md.appendMarkdown(`$(account) ${plain(c.author)} ·$(calendar) ${date.toLocaleString()} (${ago(c.time)}) · $(git-commit) \`${c.hash.slice(0, 8)}\`\n\n`);
  const arg = encodeURIComponent(JSON.stringify([repo.id, c.hash]));
  md.appendMarkdown(`[$(list-tree) ${t('Show this commit in Log')}](command:megagit.revealCommit?${arg})`);
  return md;
}

export function registerBlame(ctx: vscode.ExtensionContext, app: App): void {
  const deco = vscode.window.createTextEditorDecorationType({
    before: { color: new vscode.ThemeColor('editorLineNumber.foreground'), margin: '0 1.5em 0 0', fontStyle: 'normal', fontWeight: 'normal' },
  });
  const annotated = new Map<string, vscode.DecorationOptions[]>();

  const apply = (editor: vscode.TextEditor) => editor.setDecorations(deco, annotated.get(editor.document.uri.toString()) ?? []);

  async function annotate(editor: vscode.TextEditor): Promise<void> {
    const doc = editor.document;
    const repo = doc.uri.scheme === 'file' ? app.repos.forPath(doc.uri.fsPath) : undefined;
    if (!repo) {
      app.host.notify('warn', t('This file is not inside a Git repository.'));
      return;
    }
    const lines = await blameFile(repo, repo.rel(doc.uri.fsPath) ?? doc.uri.fsPath, doc.isDirty ? doc.getText() : undefined);
    if (!lines) {
      app.host.notify('warn', t('This file has no history yet: it was never committed.'));
      return;
    }
    const width = 26;
    const pad = (s: string) => (s.length > width ? s.slice(0, width - 1) + '…' : s.padEnd(width, '\u00a0'));
    const options: vscode.DecorationOptions[] = [];
    for (let i = 0; i < Math.min(lines.length, doc.lineCount); i++) {
      const c = lines[i];
      const date = new Date(c.time * 1000);
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const text = isLocal(c) ? t('not committed yet') : `${day} ${c.author}`;
      options.push({ range: new vscode.Range(i, 0, i, 0), hoverMessage: hover(repo, c), renderOptions: { before: { contentText: pad(text).replace(/ /g, '\u00a0') } } });
    }
    annotated.set(doc.uri.toString(), options);
    apply(editor);
  }

  // ------------------------------------------------------------------ current line
  const lineDeco = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor('editorCodeLens.foreground'), margin: '0 0 0 3em', fontStyle: 'italic' },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedOpen,
  });
  /** Blame of a document version; undefined = the file has no history (new, ignored, not in a repository). */
  const cache = new Map<string, { key: string; whole?: Promise<BlameCommit[] | undefined>; lines: Map<number, Promise<BlameCommit | undefined>> }>();
  /** Unsaved or very long files are asked line by line: tracing one line is cheap, a whole file is not. */
  const perLine = (doc: vscode.TextDocument) => doc.isDirty || doc.lineCount > 5000;
  const me = new Map<number, Promise<{ name?: string; email?: string }>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shown: vscode.TextEditor | undefined;
  const enabled = () => vscode.workspace.getConfiguration('megagit').get<boolean>('inlineBlame') !== false;

  const clearLine = () => {
    shown?.setDecorations(lineDeco, []);
    shown = undefined;
  };

  function identity(repo: Repo): Promise<{ name?: string; email?: string }> {
    let p = me.get(repo.id);
    if (!p) {
      p = Promise.all([repo.config('user.name'), repo.config('user.email')]).then(
        ([name, email]) => ({ name, email }),
        () => ({}),
      );
      me.set(repo.id, p);
    }
    return p;
  }

  async function showLine(editor: vscode.TextEditor): Promise<void> {
    const doc = editor.document;
    const repo = doc.uri.scheme === 'file' ? app.repos.forPath(doc.uri.fsPath) : undefined;
    // Several cursors or a selection over many lines: there is no single "current line".
    if (!repo || !enabled() || editor.selections.length !== 1 || !editor.selection.isSingleLine || annotated.has(doc.uri.toString())) return clearLine();
    const uri = doc.uri.toString();
    const key = `${doc.version}|${repo.status?.oid ?? ''}`;
    let entry = cache.get(uri);
    if (entry?.key !== key) {
      entry = { key, lines: new Map() };
      cache.set(uri, entry);
      if (cache.size > 12) cache.delete(cache.keys().next().value as string);
    }
    const line = editor.selection.active.line;
    const rel = repo.rel(doc.uri.fsPath) ?? doc.uri.fsPath;
    let found: Promise<BlameCommit | undefined>;
    if (perLine(doc)) {
      let one = entry.lines.get(line);
      if (!one) {
        const text = doc.isDirty ? doc.getText() : undefined;
        if (text && text.length > MAX_INLINE_CHARS) return clearLine();
        one = blameFile(repo, rel, text, line + 1).then(l => l?.[0]);
        entry.lines.set(line, one);
      }
      found = one;
    } else {
      entry.whole ??= blameFile(repo, rel);
      found = entry.whole.then(l => l?.[line]);
    }
    const [c, who] = await Promise.all([found, identity(repo)]);
    // The answer may arrive after the user has moved on.
    if (vscode.window.activeTextEditor !== editor || doc.version !== +key.split('|')[0] || editor.selection.active.line !== line) return;
    if (!c) return clearLine();
    if (shown && shown !== editor) clearLine();
    shown = editor;
    const end = doc.lineAt(line).range.end;
    editor.setDecorations(lineDeco, [{ range: new vscode.Range(end, end), hoverMessage: hover(repo, c), renderOptions: { after: { contentText: lineNote(c, who).replace(/ /g, '\u00a0') } } }]);
  }

  /** `delay`: longer while typing (blame must run again), short when only the cursor moved. */
  const schedule = (delay: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const editor = vscode.window.activeTextEditor;
      if (editor) void showLine(editor).catch(() => undefined);
      else clearLine();
    }, delay);
  };

  ctx.subscriptions.push(
    deco,
    lineDeco,
    { dispose: () => timer && clearTimeout(timer) },
    vscode.commands.registerCommand('megagit.annotate', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return void app.host.notify('info', t('Open a file in the editor first, then run Annotate.'));
      const key = editor.document.uri.toString();
      if (annotated.has(key)) {
        annotated.delete(key);
        apply(editor);
      } else {
        await annotate(editor);
        clearLine();
      }
    }),
    vscode.commands.registerCommand('megagit.toggleInlineBlame', async () => {
      const on = !enabled();
      await vscode.workspace.getConfiguration('megagit').update('inlineBlame', on, vscode.ConfigurationTarget.Global);
      app.host.notify('info', on ? t('The author and commit of the current line are shown at its end again.') : t('The note at the end of the current line is hidden. The same command brings it back.'));
    }),
    vscode.window.onDidChangeVisibleTextEditors(editors => editors.forEach(apply)),
    vscode.window.onDidChangeActiveTextEditor(() => {
      clearLine();
      schedule(150);
    }),
    vscode.window.onDidChangeTextEditorSelection(e => {
      if (e.textEditor !== vscode.window.activeTextEditor) return;
      // While the cursor travels the old note would sit on the wrong line.
      if (shown === e.textEditor) clearLine();
      const doc = e.textEditor.document;
      const entry = cache.get(doc.uri.toString());
      const known = !!entry && entry.key.startsWith(doc.version + '|') && (perLine(doc) ? entry.lines.has(e.textEditor.selection.active.line) : !!entry.whole);
      schedule(known ? 100 : 450);
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('megagit.inlineBlame')) return;
      clearLine();
      schedule(0);
    }),
    // After a commit, checkout or update the same text has another history.
    {
      dispose: app.repos.onStatus.on(repo => {
        const editor = vscode.window.activeTextEditor;
        if (editor && editor.document.uri.scheme === 'file' && app.repos.forPath(editor.document.uri.fsPath) === repo && !cache.get(editor.document.uri.toString())?.key.endsWith('|' + (repo.status?.oid ?? ''))) schedule(300);
      }),
    },
    { dispose: app.repos.onRepos.on(() => me.clear()) },
    // Line numbers shift when the text changes, so annotations are hidden on the first edit.
    vscode.workspace.onDidChangeTextDocument(e => {
      const key = e.document.uri.toString();
      if (!annotated.has(key) || !e.contentChanges.length) return;
      annotated.delete(key);
      for (const ed of vscode.window.visibleTextEditors) if (ed.document === e.document) apply(ed);
    }),
    vscode.workspace.onDidCloseTextDocument(d => {
      annotated.delete(d.uri.toString());
      cache.delete(d.uri.toString());
    }),
  );
  schedule(1000);
}
