// "Annotate": shows who changed each line last and when, in a column to the left of the code.
import * as vscode from 'vscode';
import { App } from '../core/app';
import { t } from '../core/i18n';
import { ago } from '../core/util';

interface BlameCommit {
  hash: string;
  author: string;
  time: number;
  summary: string;
}

/** Parses `git blame --porcelain`: returns the commit of every line. */
export function parseBlame(out: string): BlameCommit[] {
  const commits = new Map<string, BlameCommit>();
  const lines: BlameCommit[] = [];
  let cur: BlameCommit | undefined;
  for (const line of out.split('\n')) {
    const m = /^([0-9a-f]{40}) \d+ (\d+)/.exec(line);
    if (m) {
      cur = commits.get(m[1]);
      if (!cur) {
        cur = { hash: m[1], author: '', time: 0, summary: '' };
        commits.set(m[1], cur);
      }
    } else if (!cur) continue;
    else if (line.startsWith('author ')) cur.author = line.slice(7);
    else if (line.startsWith('author-time ')) cur.time = +line.slice(12);
    else if (line.startsWith('summary ')) cur.summary = line.slice(8);
    else if (line.startsWith('\t')) lines.push(cur);
  }
  return lines;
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
    let lines: BlameCommit[];
    try {
      const res = await repo.read(['blame', '--porcelain', '--', repo.rel(doc.uri.fsPath) ?? doc.uri.fsPath]);
      lines = parseBlame(res.stdout);
    } catch {
      app.host.notify('warn', t('This file has no history yet: it was never committed.'));
      return;
    }
    const width = 26;
    const pad = (s: string) => (s.length > width ? s.slice(0, width - 1) + '…' : s.padEnd(width, '\u00a0'));
    const options: vscode.DecorationOptions[] = [];
    for (let i = 0; i < Math.min(lines.length, doc.lineCount); i++) {
      const c = lines[i];
      const local = /^0+$/.test(c.hash);
      const date = new Date(c.time * 1000);
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const text = local ? t('not committed yet') : `${day} ${c.author}`;
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      if (local) md.appendText(t('You changed this line and have not committed it yet.'));
      else {
        md.appendMarkdown(`**${c.summary.replace(/[\\`*_{}[\]<>]/g, '\\$&')}**\n\n`);
        md.appendMarkdown(`$(account) ${c.author} · $(calendar) ${date.toLocaleString()} (${ago(c.time)}) · $(git-commit) \`${c.hash.slice(0, 8)}\`\n\n`);
        const arg = encodeURIComponent(JSON.stringify([repo.id, c.hash]));
        md.appendMarkdown(`[$(list-tree) ${t('Show this commit in Log')}](command:megagit.revealCommit?${arg})`);
      }
      options.push({ range: new vscode.Range(i, 0, i, 0), hoverMessage: md, renderOptions: { before: { contentText: pad(text).replace(/ /g, '\u00a0') } } });
    }
    annotated.set(doc.uri.toString(), options);
    apply(editor);
  }

  ctx.subscriptions.push(
    deco,
    vscode.commands.registerCommand('megagit.annotate', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return void app.host.notify('info', t('Open a file in the editor first, then run Annotate.'));
      const key = editor.document.uri.toString();
      if (annotated.has(key)) {
        annotated.delete(key);
        apply(editor);
      } else await annotate(editor);
    }),
    vscode.window.onDidChangeVisibleTextEditors(editors => editors.forEach(apply)),
    // Line numbers shift when the text changes, so annotations are hidden on the first edit.
    vscode.workspace.onDidChangeTextDocument(e => {
      const key = e.document.uri.toString();
      if (!annotated.has(key) || !e.contentChanges.length) return;
      annotated.delete(key);
      for (const ed of vscode.window.visibleTextEditors) if (ed.document === e.document) apply(ed);
    }),
    vscode.workspace.onDidCloseTextDocument(d => annotated.delete(d.uri.toString())),
  );
}
