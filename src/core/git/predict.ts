// Conflict prediction: tries a merge in memory (git merge-tree, Git 2.38+) without touching files, the index or branches.
import { Fact } from '../host';
import { t, tn } from '../i18n';
import { clip } from '../util';
import { Repo } from './repo';

/**
 * Files that would conflict when `theirs` is merged into `ours`.
 * [] = a clean merge; undefined = unknown (old Git, unrelated histories, bad revision).
 */
export async function predictConflicts(repo: Repo, ours: string, theirs: string): Promise<string[] | undefined> {
  let r;
  try {
    r = await repo.read(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ours, theirs], { ok: [1, 128, 129], quiet: true });
  } catch {
    return undefined;
  }
  if (r.code === 0) return [];
  if (r.code !== 1) return undefined;
  // "<tree>\0<file>\0<file>\0\0"
  const parts = r.stdout.split('\0');
  // A bad revision also exits with 1, but prints no tree.
  if (!/^[0-9a-f]{40,64}$/.test(parts[0].trim())) return undefined;
  const files: string[] = [];
  for (const p of parts.slice(1)) {
    if (!p) break;
    if (!files.includes(p)) files.push(p);
  }
  return files;
}

/**
 * The prediction as a line for a preview dialog. `rebase`: commits are replayed one by one,
 * so the merge-based answer is an estimate (it tells whether the end results collide).
 */
export async function conflictFact(repo: Repo, ours: string, theirs: string, rebase = false): Promise<Fact | undefined> {
  const files = await predictConflicts(repo, ours, theirs);
  if (!files) return undefined;
  if (!files.length) {
    return { kind: 'ok', text: rebase ? t('Checked: no conflicts are expected — the two sides changed different places.') : t('Checked: this merge goes through without conflicts — the two sides changed different places.') };
  }
  return {
    kind: 'warn',
    text:
      tn(files.length, 'Checked: a conflict is expected in {n} file — both sides changed the same lines:|Checked: conflicts are expected in {n} files — both sides changed the same lines:') +
      ' ' +
      t('Git will stop and ask you to choose. Nothing is lost, and you can abort at any moment.'),
    items: clip(files, 8),
  };
}
