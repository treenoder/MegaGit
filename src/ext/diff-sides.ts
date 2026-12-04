// A note inside each side of a diff that says what the side is: "Before: Last commit" / "After: Your file".
// An editor gives an extension no header above a side of a diff, so the note is drawn after the text of a line
// near the top of what is on screen. It stays on its line while the text scrolls, and moves to a new line only when
// scrolling has stopped and its line is out of sight: a note that followed every step of the scroll would flicker.
import * as vscode from 'vscode';
import { debounce } from '../core/util';
import { SCHEME } from './content';

/** How many lines on screen are looked at, from the top. */
const LOOK = 120;
/** A line this short leaves room for the note in any editor. */
const SHORT = 24;
/** Scrolling is over when the visible lines have not changed for this long. */
const SCROLL_MS = 250;

export type SideNotes = (original: vscode.Uri, modified: vscode.Uri) => { left: string; right: string; both: string } | undefined;

/** Returns a function that reports the notes shown right now (diagnostics). */
export function registerDiffSides(ctx: vscode.ExtensionContext, notes: SideNotes): () => { file: string; line: number; text: string }[] {
  const type = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor('badge.foreground'),
      backgroundColor: new vscode.ThemeColor('badge.background'),
      margin: '0 0 0 2.5em',
      fontStyle: 'normal',
      fontWeight: 'normal',
      // The text after "none" goes into the style of the note as it is.
      textDecoration: 'none; padding: 0 0.7em; border-radius: 3px; white-space: pre',
    },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedOpen,
  });
  const shown = new Map<vscode.TextEditor, { line: number; text: string }>();
  const enabled = () => vscode.workspace.getConfiguration('megagit').get<boolean>('diffSideNotes') !== false;

  /** The editors that are a side of a MegaGit diff right now, with the note of each. */
  function wanted(): Map<vscode.TextEditor, string> {
    const res = new Map<vscode.TextEditor, string>();
    if (!enabled()) return res;
    const oneColumn = vscode.workspace.getConfiguration('diffEditor').get<boolean>('renderSideBySide') === false;
    for (const group of vscode.window.tabGroups.all) {
      const input = group.activeTab?.input;
      if (!(input instanceof vscode.TabInputTextDiff) || input.original.scheme !== SCHEME) continue;
      const n = notes(input.original, input.modified);
      if (!n) continue;
      const original = input.original.toString();
      const modified = input.modified.toString();
      const sides: { left?: vscode.TextEditor; right?: vscode.TextEditor } = {};
      for (const editor of vscode.window.visibleTextEditors) {
        // The same file may be open as an ordinary editor in another group: that one is not a side of the diff.
        if (editor.viewColumn !== undefined && editor.viewColumn !== group.viewColumn) continue;
        const uri = editor.document.uri.toString();
        if (uri === original) sides.left = editor;
        else if (uri === modified) sides.right = editor;
      }
      if (sides.left) res.set(sides.left, n.left);
      // A diff set to one column shows the removed lines among the lines of the right side: one note names both.
      // (A diff the IDE draws in one column by itself, for lack of room, cannot be told from a wide one.)
      if (sides.right) res.set(sides.right, sides.left && !oneColumn ? n.right : n.both);
    }
    return res;
  }

  /** Is the line on screen as a whole? The first and the last line on screen are often cut in half by the edge. */
  function inSight(editor: vscode.TextEditor, line: number): boolean {
    const last = editor.document.lineCount - 1;
    return line <= last && editor.visibleRanges.some(r => (r.start.line < line || (r.start.line === line && line === 0)) && (line < r.end.line || (line === r.end.line && line === last)));
  }

  /**
   * The line for the note: the first short line on screen, or the shortest one when all are long. The note comes
   * after the text of its line, and a side of a diff is narrow: after a long line it would be out of sight.
   */
  function pick(editor: vscode.TextEditor): number {
    const doc = editor.document;
    const ranges = editor.visibleRanges;
    if (!ranges.length) return 0;
    // The line of the cursor is where the author of the line is written.
    const cursor = editor.selection.active.line;
    let best = -1;
    let width = Infinity;
    let seen = 0;
    for (const r of ranges) {
      const first = Math.min(doc.lineCount - 1, r.start.line + (r.start.line > 0 ? 1 : 0));
      const last = Math.min(doc.lineCount - 1, Math.max(first, r.end.line - (r.end.line < doc.lineCount - 1 ? 1 : 0)));
      for (let line = first; line <= last && seen < LOOK; line++, seen++) {
        if (line === cursor) continue;
        const w = doc.lineAt(line).text.replace(/\t/g, '    ').length;
        if (w <= SHORT) return line;
        if (w < width) [best, width] = [line, w];
      }
    }
    return best < 0 ? Math.min(doc.lineCount - 1, ranges[0].start.line) : best;
  }

  function place(): void {
    const want = wanted();
    const visible = vscode.window.visibleTextEditors;
    for (const editor of [...shown.keys()]) {
      if (want.has(editor)) continue;
      shown.delete(editor);
      if (visible.includes(editor)) editor.setDecorations(type, []);
    }
    for (const [editor, text] of want) {
      const cur = shown.get(editor);
      const line = cur && inSight(editor, cur.line) ? cur.line : pick(editor);
      if (cur && cur.line === line && cur.text === text) continue;
      shown.set(editor, { line, text });
      const end = editor.document.lineAt(line).range.end;
      editor.setDecorations(type, [{ range: new vscode.Range(end, end), renderOptions: { after: { contentText: text } } }]);
    }
  }

  const soon = debounce(place, 50);
  const afterScroll = debounce(place, SCROLL_MS);

  ctx.subscriptions.push(
    type,
    vscode.window.onDidChangeVisibleTextEditors(soon),
    vscode.window.tabGroups.onDidChangeTabs(soon),
    vscode.window.onDidChangeTextEditorVisibleRanges(e => {
      if (shown.has(e.textEditor)) afterScroll();
    }),
    vscode.workspace.onDidChangeTextDocument(e => {
      // The note moves with its line by itself; the number of that line is kept in step with it.
      for (const [editor, s] of shown) {
        if (editor.document !== e.document) continue;
        const at = s.line;
        // A change of several lines over the note (the document was loaded again) leaves it nowhere in particular.
        let lost = false;
        for (const c of e.contentChanges) {
          const many = c.range.start.line !== c.range.end.line || c.text.includes('\n');
          if (c.range.end.line < at) s.line += c.text.split('\n').length - 1 - (c.range.end.line - c.range.start.line);
          else if (c.range.start.line <= at && many) lost = true;
        }
        if (lost || s.line < 0 || s.line >= e.document.lineCount) {
          shown.delete(editor);
          soon();
        }
      }
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('megagit.diffSideNotes') || e.affectsConfiguration('diffEditor.renderSideBySide')) place();
    }),
  );
  soon();
  return () => [...shown].map(([editor, s]) => ({ file: editor.document.uri.path, line: s.line, text: s.text }));
}
