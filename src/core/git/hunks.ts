// Partial commit: the changes of one file split into blocks ("hunks") that can be ticked one by one.
// A ticked block is in the index (it goes into the next commit), an unticked one is only in the working file.
import { Repo } from './repo';

/** At most this many lines of each side of a block are sent to the view. */
const MAX_LINES = 40;

export interface Hunk {
  /** Ticked: already in the index. */
  staged: boolean;
  /** Position as git printed it ("-10,2 +10,3"); identifies the block when it is toggled. */
  range: string;
  /** Line of the working file where the block starts. */
  line: number;
  /** Line of the last commit (HEAD) where the removed lines start. */
  origLine: number;
  removed: string[];
  added: string[];
  /** Real numbers of removed / added lines (the arrays above may be cut). */
  removedCount: number;
  addedCount: number;
}

interface RawHunk {
  range: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** The block exactly as git printed it, header line included. */
  body: string;
  removed: string[];
  added: string[];
}

interface ParsedDiff {
  /** Everything before the first block: "diff --git", "index", "---", "+++". */
  header: string;
  hunks: RawHunk[];
}

/** Parses `git diff -U0` of ONE file. */
export function parseHunks(diff: string): ParsedDiff {
  const lines = diff.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const header: string[] = [];
  const hunks: RawHunk[] = [];
  let cur: RawHunk | undefined;
  let body: string[] = [];
  const close = () => {
    if (cur) cur.body = body.join('\n') + '\n';
  };
  for (const line of lines) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m) {
      close();
      cur = { range: `-${m[1]},${m[2] ?? 1} +${m[3]},${m[4] ?? 1}`, oldStart: +m[1], oldCount: +(m[2] ?? 1), newStart: +m[3], newCount: +(m[4] ?? 1), body: '', removed: [], added: [] };
      hunks.push(cur);
      body = [line];
    } else if (!cur) header.push(line);
    else {
      body.push(line);
      if (line.startsWith('-')) cur.removed.push(line.slice(1).replace(/\r$/, ''));
      else if (line.startsWith('+')) cur.added.push(line.slice(1).replace(/\r$/, ''));
    }
  }
  close();
  return { header: header.length ? header.join('\n') + '\n' : '', hunks };
}

function rawDiff(repo: Repo, path: string, staged: boolean): Promise<string> {
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0'];
  if (staged) args.push('--cached');
  return repo.read([...args, '--', path]).then(
    r => r.stdout,
    () => '',
  );
}

/** Blocks of changes of a file: the ticked ones (index) and the unticked ones (working file), in file order. */
export async function fileHunks(repo: Repo, path: string): Promise<Hunk[]> {
  const [staged, unstaged] = await Promise.all([rawDiff(repo, path, true), rawDiff(repo, path, false)]);
  const s = parseHunks(staged).hunks;
  const u = parseHunks(unstaged).hunks;
  const view = (h: RawHunk, isStaged: boolean, line: number, origLine: number): Hunk => ({
    staged: isStaged,
    range: h.range,
    line: Math.max(1, line),
    origLine: Math.max(1, origLine),
    removed: h.removed.slice(0, MAX_LINES),
    added: h.added.slice(0, MAX_LINES),
    removedCount: h.removed.length,
    addedCount: h.added.length,
  });
  const out: Hunk[] = [];
  for (const h of u) {
    // An unticked block is positioned in the index; ticked blocks above it shift it against the last commit.
    let shift = 0;
    for (const x of s) if ((x.newCount ? x.newStart + x.newCount - 1 : x.newStart) < h.oldStart) shift += x.newCount - x.oldCount;
    out.push(view(h, false, h.newCount ? h.newStart : h.newStart + 1, (h.oldCount ? h.oldStart : h.oldStart + 1) - shift));
  }
  for (const h of s) {
    // A ticked block is positioned in the index; later unticked edits above it shift it in the working file.
    let shift = 0;
    for (const x of u) if (x.oldStart < h.newStart) shift += x.newCount - x.oldCount;
    out.push(view(h, true, (h.newCount ? h.newStart : h.newStart + 1) + shift, h.oldCount ? h.oldStart : h.oldStart + 1));
  }
  return out.sort((a, b) => a.line - b.line || Number(b.staged) - Number(a.staged));
}

/** A block of changes as an editor showing one side of the diff sees it. */
export interface HunkBlock {
  /** 0-based first and last line in that editor. */
  first: number;
  last: number;
  staged: boolean;
  /** Identifies the block for toggleHunk. */
  range: string;
  /** False: this side has no lines of the change (it only removes text); the block is the line right below the removed text. */
  own: boolean;
}

/**
 * Where the blocks of changes are in an editor that shows one side of the diff.
 * 'working' is the file being edited (its added lines), 'head' the last commit (its removed lines).
 * `anchors`: a block that only removes lines has nothing to show in the working file; give it the line below the removal,
 * so it can still be marked and toggled where the removed lines are drawn inside the same editor (inline diff).
 */
export function hunkBlocks(hunks: Hunk[], side: 'working' | 'head', lineCount: number, anchors = false): HunkBlock[] {
  const out: HunkBlock[] = [];
  for (const h of hunks) {
    const count = side === 'working' ? h.addedCount : h.removedCount;
    const first = (side === 'working' ? h.line : h.origLine) - 1;
    if (count && first < lineCount) out.push({ first, last: Math.min(first + count, lineCount) - 1, staged: h.staged, range: h.range, own: true });
    else if (!count && anchors && side === 'working' && lineCount) {
      const line = Math.min(first, lineCount - 1);
      out.push({ first: line, last: line, staged: h.staged, range: h.range, own: false });
    }
  }
  return out;
}

/**
 * Ticks (moves into the index) or unticks one block. The block is looked up again in a fresh diff,
 * so a stale view can never apply the wrong lines. Returns false when the block no longer exists.
 */
export async function toggleHunk(repo: Repo, path: string, hunk: { staged: boolean; range: string }): Promise<boolean> {
  const diff = parseHunks(await rawDiff(repo, path, hunk.staged));
  const raw = diff.hunks.find(h => h.range === hunk.range);
  if (!raw || !diff.header) return false;
  const args = ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn'];
  if (hunk.staged) args.push('-R');
  await repo.mutate([...args, '-'], { input: diff.header + raw.body });
  return true;
}

/**
 * Lines of the file on disk → the same lines in the last commit (HEAD).
 * `git log -L` counts lines of the committed file, while the user selects lines of the file being edited.
 * Returns undefined when the whole selection is new, uncommitted text.
 */
export async function toHeadLines(repo: Repo, path: string, lines: [number, number]): Promise<[number, number] | undefined> {
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', 'HEAD', '--', path];
  const diff = await repo.read(args, { quiet: true }).then(
    r => r.stdout,
    () => '',
  );
  const hunks = parseHunks(diff).hunks;
  /** `up`: a line inside changed text snaps to the end (true) or the start (false) of what it replaced. */
  const map = (line: number, up: boolean): number | undefined => {
    let shift = 0;
    for (const h of hunks) {
      const newEnd = h.newStart + h.newCount - 1;
      if (h.newCount && line >= h.newStart && line <= newEnd) return h.oldCount ? (up ? h.oldStart + h.oldCount - 1 : h.oldStart) : undefined;
      // A hunk that only deletes sits "after line newStart" of the new file.
      if ((h.newCount ? newEnd : h.newStart) < line) shift += h.oldCount - h.newCount;
    }
    return line + shift;
  };
  let [a, b] = lines;
  let start: number | undefined;
  let end: number | undefined;
  // Skip added lines at the edges of the selection.
  for (; a <= b && (start = map(a, false)) === undefined; a++);
  for (; b >= a && (end = map(b, true)) === undefined; b--);
  if (start === undefined || end === undefined) return undefined;
  return [Math.min(start, end), Math.max(start, end)];
}
