// Who changed a line last: parsing of `git blame --porcelain` and the short text shown at the end of the current line.
import { t } from '../i18n';
import { ago } from '../util';
import { Repo } from './repo';

export interface BlameCommit {
  hash: string;
  author: string;
  email: string;
  time: number;
  summary: string;
}

export const isLocal = (c: BlameCommit) => /^0+$/.test(c.hash);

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
        cur = { hash: m[1], author: '', email: '', time: 0, summary: '' };
        commits.set(m[1], cur);
      }
    } else if (!cur) continue;
    else if (line.startsWith('author ')) cur.author = line.slice(7);
    else if (line.startsWith('author-mail ')) cur.email = line.slice(12).replace(/^<|>$/g, '');
    else if (line.startsWith('author-time ')) cur.time = +line.slice(12);
    else if (line.startsWith('summary ')) cur.summary = line.slice(8);
    else if (line.startsWith('\t')) lines.push(cur);
  }
  return lines;
}

/**
 * Blame of a file. `contents` is the text in the editor (possibly unsaved): lines are matched against it,
 * so the answer is right even while the user is typing. Returns undefined when the file has no history.
 */
export async function blameFile(repo: Repo, relPath: string, contents?: string, line?: number): Promise<BlameCommit[] | undefined> {
  const args = ['blame', '--porcelain'];
  // One line (1-based) is traced much faster than a whole file.
  if (line) args.push('-L', `${line},${line}`);
  if (contents !== undefined) args.push('--contents', '-');
  try {
    const res = await repo.read([...args, '--', relPath], { input: contents, quiet: true });
    return parseBlame(res.stdout);
  } catch {
    return undefined;
  }
}

/** "You, 3 days ago • Fix the login form" — the note at the end of the current line. */
export function lineNote(c: BlameCommit, me?: { name?: string; email?: string }, now = Date.now()): string {
  if (isLocal(c)) return t('You • not committed yet');
  const mine = (!!me?.email && me.email.toLowerCase() === c.email.toLowerCase()) || (!!me?.name && me.name === c.author);
  const summary = c.summary.length > 60 ? c.summary.slice(0, 59) + '…' : c.summary;
  return `${mine ? t('You') : c.author}, ${ago(c.time, now)} • ${summary}`;
}
