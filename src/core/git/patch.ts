// The text of a change, cut to a size that fits a preview dialog: the user sees which lines an operation takes away.
import { PatchFile, PatchPreview } from '../host';
import { chunkPaths } from './exec';
import { Repo } from './repo';

const MAX_FILES = 20;
const MAX_FILE_LINES = 80;
const MAX_LINES = 400;
const MAX_WIDTH = 300;

/** Parses `git diff` of several files into what the preview shows. */
export function parsePatch(diff: string, title: string, hiddenFiles = 0): PatchPreview {
  const files: PatchFile[] = [];
  let cur: PatchFile | undefined;
  let inHunk = false;
  let total = 0;
  for (const raw of diff.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
    if (head) {
      cur = { path: head[2], lines: [], more: 0 };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur || !line) continue; // (an empty line of the file still has its sign in front)
    if (!inHunk) {
      // The header of a file: only what says something the lines below do not.
      if (/^Binary files /.test(line) || line === 'GIT binary patch') cur.binary = true;
      else if (line.startsWith('deleted file')) cur.deleted = true;
      else if (line.startsWith('new file')) cur.added = true;
      else if (line.startsWith('rename from ')) cur.from = line.slice(12);
      if (!line.startsWith('@@')) continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) inHunk = true;
    const sign = hunk ? '@' : line[0] === '+' || line[0] === '-' ? line[0] : line[0] === '\\' ? undefined : ' ';
    if (!sign) continue; // "\ No newline at end of file"
    if (cur.lines.length >= MAX_FILE_LINES || total >= MAX_LINES) {
      if (!hunk) cur.more++;
      continue;
    }
    cur.lines.push({ sign, text: hunk ? hunk[1] : line.slice(1, MAX_WIDTH + 1) });
    total++;
  }
  // A cut that ends on the header of a block shows nothing of that block.
  for (const f of files) while (f.lines.length && f.lines[f.lines.length - 1].sign === '@' && f.more) f.lines.pop();
  return { title, files, more: hiddenFiles };
}

/** What the working files (index included) differ in from the last commit, for the given paths. */
export async function uncommittedPatch(repo: Repo, paths: string[], title: string): Promise<PatchPreview | undefined> {
  if (!paths.length) return undefined;
  const shown = (chunkPaths(paths)[0] ?? []).slice(0, MAX_FILES);
  const res = await repo
    .read(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '-U2', 'HEAD', '--', ...shown], { quiet: true })
    .catch(() => undefined);
  if (!res?.stdout.trim()) return undefined;
  return parsePatch(res.stdout, title, paths.length - shown.length);
}
