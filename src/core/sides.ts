// What the two sides of a diff are, in words: for the title of its tab and for the note drawn inside each side.
import { DiffRequest, RevSide } from './host';
import { t } from './i18n';

const HASH = /^[0-9a-f]{40}/;

/** Short name of a side, for a title: "Last commit", "Your file", "Commit 1a2b3c4d", a branch. */
export function sideName(side: RevSide, where: 'left' | 'right' = 'right'): string {
  if (side === 'working') return t('Your file');
  if (side === 'empty') return where === 'left' ? t('Did not exist') : t('Deleted');
  if (side.ref === 'HEAD') return t('Last commit');
  if (!HASH.test(side.ref)) return side.ref;
  return side.ref.length === 40 ? t('Commit {0}', side.ref.slice(0, 8)) : side.ref.slice(0, 8) + side.ref.slice(40);
}

type Words = Pick<DiffRequest, 'title' | 'names'>;
const baseName = (path: string) => path.split('/').pop() ?? path;

/** The changes one commit made to a file: what was before the commit and what it left. */
export function commitWords(hash: string, path: string): Words {
  const short = hash.slice(0, 8);
  return { title: `${baseName(path)} (${short}: ${t('before → after')})`, names: { left: t('Before commit {0}', short), right: t('After commit {0}', short) } };
}

/** The changes kept in a stash. */
export function stashWords(path: string): Words {
  return {
    title: `${baseName(path)} (${t('Stash: {0}', t('before → after'))})`,
    names: { left: t('Before: without the stashed changes'), right: t('After: with the stashed changes') },
  };
}

export interface DiffNames {
  /** Title of the tab: "app.ts (Last commit → Your file)". */
  title: string;
  /** The note inside the left side: "Before: Last commit". */
  left: string;
  /** The note inside the right side: "After: Your file". */
  right: string;
  /** Both notes in one, for a diff drawn in one column: "Before: Last commit → After: Your file". */
  both: string;
}

export function diffNames(req: DiffRequest): DiffNames {
  const file = baseName(req.path);
  const left = sideName(req.left, 'left');
  const right = sideName(req.right, 'right');
  const note = (side: RevSide, where: 'left' | 'right', name: string): string => {
    const given = where === 'left' ? req.names?.left : req.names?.right;
    // An empty side is explained: an empty half of the diff looks like a fault otherwise.
    if (side === 'empty') {
      const why = where === 'left' ? t('no such file') : t('the file is deleted');
      if (given) return `${given} — ${why}`;
      return where === 'left' ? t('Before: {0}', why) : t('After: {0}', why);
    }
    if (given) return given;
    if (req.compare) return name;
    return where === 'left' ? t('Before: {0}', name) : t('After: {0}', name);
  };
  const arrow = req.compare ? '↔' : '→';
  const notes = { left: note(req.left, 'left', left), right: note(req.right, 'right', right) };
  return { title: req.title ?? `${file} (${left} ${arrow} ${right})`, ...notes, both: `${notes.left}  ${arrow}  ${notes.right}` };
}
