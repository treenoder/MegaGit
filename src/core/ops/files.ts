// Operations on files and uncommitted changes: rollback, ignore, delete, conflicts, stash.
import { promises as fs } from 'fs';
import * as path from 'path';
import { App } from '../app';
import { GitError, chunkPaths } from '../git/exec';
import { parseNameStatus } from '../git/parse';
import { Repo } from '../git/repo';
import { FileChange } from '../git/types';
import { DiffRequest, Fact } from '../host';
import { t, tn } from '../i18n';
import { ago, clip } from '../util';
import { opInfo } from './catalog';

export async function rollback(app: App, repo: Repo, files: FileChange[]): Promise<void> {
  if (!files.length) return;
  const hasHead = !!repo.status?.oid;
  const untracked = files.filter(f => f.kind === 'untracked');
  const tracked = files.filter(f => f.kind !== 'untracked');
  const added = tracked.filter(f => (f.x === 'A' && !f.orig) || !hasHead);
  const restore = tracked.filter(f => !added.includes(f));
  const info = opInfo('rollback');
  const facts: Fact[] = [];
  if (restore.length) {
    facts.push({ kind: 'danger', text: tn(restore.length, 'Your uncommitted edits in {n} file will be deleted:|Your uncommitted edits in {n} files will be deleted:'), items: clip(restore.map(f => f.path), 8) });
  }
  if (added.length) {
    facts.push({ kind: 'info', text: tn(added.length, '{n} newly added file is not deleted: it just becomes "unversioned" again.|{n} newly added files are not deleted: they just become "unversioned" again.'), items: clip(added.map(f => f.path), 4) });
  }
  if (untracked.length) {
    facts.push({ kind: 'warn', text: tn(untracked.length, '{n} unversioned file will be moved to the Recycle Bin (you can restore it from there):|{n} unversioned files will be moved to the Recycle Bin (you can restore them from there):'), items: clip(untracked.map(f => f.path), 6) });
  }
  const res = await app.preview({
    op: 'rollback',
    title: tn(files.length, 'Rollback {n} file|Rollback {n} files'),
    danger: 2,
    intro: info.what,
    facts,
    diagram: restore.length ? info.diagram : undefined,
    command: restore.length ? 'git restore --source=HEAD --staged --worktree -- <files>' : undefined,
    undo: info.undo,
    confirm: t('Rollback'),
  });
  if (!res) return;
  await app.run(t('Rolling back…'), repo, async () => {
    if (added.length) await repo.unstage(added.map(f => f.path));
    if (restore.length) {
      const paths = restore.flatMap(f => (f.orig ? [f.path, f.orig] : [f.path]));
      await repo.lock(async () => {
        for (const chunk of chunkPaths(paths)) await repo.run(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...chunk]);
      });
    }
    if (untracked.length) await app.host.trash(untracked.map(f => repo.abs(f.path)));
    return true;
  });
}

export async function deleteFiles(app: App, repo: Repo, files: FileChange[]): Promise<void> {
  const sure = await app.host.confirm(
    tn(files.length, 'Delete {n} file?|Delete {n} files?'),
    clip(files.map(f => f.path), 10).join('\n') + '\n\n' + t('The files are moved to the Recycle Bin.'),
    t('Delete'),
  );
  if (!sure) return;
  await app.run(t('Deleting…'), repo, async () => {
    await app.host.trash(files.map(f => repo.abs(f.path)));
    return true;
  });
}

export async function ignore(app: App, repo: Repo, relPath: string): Promise<void> {
  const isDir = relPath.endsWith('/');
  const clean = relPath.replace(/\/$/, '');
  const base = path.posix.basename(clean);
  const ext = path.posix.extname(base);
  const dir = path.posix.dirname(clean);
  const options = [
    { label: '/' + clean + (isDir ? '/' : ''), detail: isDir ? t('Only this folder') : t('Only this file'), value: '/' + clean + (isDir ? '/' : ''), icon: 'file' },
  ];
  if (!isDir && ext) options.push({ label: '*' + ext, detail: t('All files with the extension {0}, anywhere in the repository', ext), value: '*' + ext, icon: 'files' });
  if (!isDir) options.push({ label: base, detail: t('Any file named {0}, in any folder', base), value: base, icon: 'files' });
  if (dir !== '.') options.push({ label: '/' + dir + '/', detail: t('The whole folder {0}', dir), value: '/' + dir + '/', icon: 'folder' });
  const pattern = await app.host.pick(options, { title: opInfo('ignore').title, placeholder: t('What should Git stop showing? (a line is added to .gitignore)') });
  if (!pattern) return;
  const file = repo.abs('.gitignore');
  const old = await fs.readFile(file, 'utf8').catch(() => '');
  if (old.split(/\r?\n/).includes(pattern)) return;
  await fs.writeFile(file, old + (old && !old.endsWith('\n') ? '\n' : '') + pattern + '\n');
  await app.repos.refreshNow(repo, false);
  app.host.notify('info', t('Added "{0}" to .gitignore. Commit the .gitignore file so the rule works for teammates too.', pattern), [{ label: t('Open .gitignore'), run: () => app.host.openFile(file, true) }]);
}

// ------------------------------------------------------------------ conflicts

/** Names of the two sides of the current conflict, for button labels. */
export function conflictSides(repo: Repo): { ours: string; theirs: string } {
  const info = repo.status?.stateInfo ?? {};
  return { ours: info.ours ?? t('current'), theirs: info.theirs ?? t('incoming') };
}

export async function acceptSide(app: App, repo: Repo, paths: string[], side: 'ours' | 'theirs'): Promise<void> {
  await app.run(t('Resolving…'), repo, async () => {
    await repo.lock(async () => {
      for (const p of paths) {
        try {
          await repo.run(['checkout', '--' + side, '--', p]);
          await repo.run(['add', '--', p]);
        } catch {
          // That side deleted the file: resolving in its favour means deleting it.
          await repo.run(['rm', '-q', '--', p], { ok: [1] });
        }
      }
    });
    return true;
  });
}

export async function markResolved(app: App, repo: Repo, paths: string[]): Promise<void> {
  for (const p of paths) {
    const text = await fs.readFile(repo.abs(p), 'utf8').catch(() => '');
    if (/^(<{7}|>{7}) /m.test(text)) {
      const sure = await app.host.confirm(
        t('{0} still contains conflict markers', p),
        t('Lines starting with <<<<<<< and >>>>>>> are still in the file. If you mark it as resolved, they will be committed as is.'),
        t('Mark as Resolved Anyway'),
      );
      if (!sure) return;
    }
  }
  await app.run(t('Marking as resolved…'), repo, async () => {
    await repo.stage(paths);
    return true;
  });
}

export function openMerge(app: App, repo: Repo, relPath: string): void {
  const s = conflictSides(repo);
  app.host.openMerge(repo.root, relPath, s.ours, s.theirs);
}

// ------------------------------------------------------------------ stash

export async function stashSave(app: App, repo: Repo, paths?: string[]): Promise<void> {
  const st = repo.status;
  const count = paths?.length ?? st?.files.length ?? 0;
  if (!count) {
    app.host.notify('info', app.label(repo) + t('There are no uncommitted changes to stash.'));
    return;
  }
  const info = opInfo('stash');
  const res = await app.preview({
    op: 'stash',
    title: paths ? tn(paths.length, 'Stash {n} file|Stash {n} files') : t('Stash changes'),
    danger: 0,
    intro: info.what,
    diagram: info.diagram,
    fields: [
      { id: 'message', type: 'text', label: t('Note (optional)'), value: '', placeholder: t('What is in this stash? e.g. "half-done login form"') },
      { id: 'untracked', type: 'checkbox', label: t('Include unversioned (new) files'), value: true },
    ],
    command: 'git stash push --include-untracked',
    undo: info.undo,
    confirm: t('Stash'),
    required: true,
  });
  if (!res) return;
  const args = ['stash', 'push'];
  if (res.values.untracked) args.push('--include-untracked');
  const msg = String(res.values.message).trim();
  if (msg) args.push('-m', msg);
  if (paths?.length) args.push('--', ...paths);
  const ok = await app.run(t('Stashing…'), repo, async () => {
    await repo.mutate(args);
    return true;
  });
  if (ok) app.host.notify('info', app.label(repo) + t('Changes are on the shelf. Your files are clean now.'), [{ label: t('Bring Back (Unstash)'), run: () => stashApply(app, repo, 0, true) }]);
}

export async function stashApply(app: App, repo: Repo, index: number, pop: boolean): Promise<void> {
  const ok = await app.run(t('Unstashing…'), repo, async () => {
    const verb = pop ? 'pop' : 'apply';
    try {
      await repo.mutate(['stash', verb, '--index', `stash@{${index}}`]);
    } catch (e) {
      // The ticked (staged) part no longer applies cleanly: bring the changes back without restoring the ticks.
      if (e instanceof GitError && /without --index/i.test(e.output)) await repo.mutate(['stash', verb, `stash@{${index}}`]);
      else throw e;
    }
    return true;
  });
  if (ok) app.host.notify('info', app.label(repo) + (pop ? t('Stashed changes are back in your files and removed from the shelf.') : t('Stashed changes are back in your files. A copy stays on the shelf.')));
}

export async function stashDrop(app: App, repo: Repo, index: number): Promise<void> {
  const list = await repo.stashes();
  const s = list.find(x => x.index === index);
  if (!s) return;
  const sure = await app.host.confirm(t('Delete this stash?'), `${s.message}\n\n` + t('The changes stored in it will be deleted. Your files are not affected.'), t('Delete Stash'));
  if (!sure) return;
  const ok = await app.run(t('Deleting stash…'), repo, async () => {
    await repo.mutate(['stash', 'drop', `stash@{${index}}`]);
    return true;
  });
  if (ok) {
    app.host.notify('info', t('Stash deleted.'), [
      { label: t('Restore'), run: () => app.run(t('Restoring stash…'), repo, () => repo.mutate(['stash', 'store', '-m', s.message, s.hash])) },
    ]);
  }
}

export async function stashShow(app: App, repo: Repo, index: number): Promise<void> {
  const ref = `stash@{${index}}`;
  const hash = await repo.resolve(ref);
  if (!hash) return;
  const res = await repo.read(['diff', '--name-status', '-z', '-M', `${hash}^1`, hash]);
  const files = parseNameStatus(res.stdout);
  const reqs: DiffRequest[] = files.map(f => ({
    repo: repo.root,
    path: f.path,
    orig: f.orig,
    left: f.status === 'A' ? 'empty' : { ref: `${hash}^1` },
    right: f.status === 'D' ? 'empty' : { ref: hash },
  }));
  // Untracked files of the stash live in its third parent.
  const third = await repo.resolve(`${hash}^3`);
  if (third) {
    const ut = await repo.read(['ls-tree', '-r', '-z', '--name-only', third]);
    for (const p of ut.stdout.split('\0').filter(Boolean)) reqs.push({ repo: repo.root, path: p, left: 'empty', right: { ref: third } });
  }
  if (!reqs.length) {
    app.host.notify('info', t('This stash is empty.'));
    return;
  }
  app.host.openChanges(t('Stash: {0}', (await repo.stashes()).find(s => s.index === index)?.message ?? ref), reqs);
}

/** Quick-pick flow: choose a stash, then what to do with it. */
export async function unstash(app: App, repo: Repo): Promise<void> {
  const list = await repo.stashes();
  if (!list.length) {
    app.host.notify('info', app.label(repo) + t('The shelf is empty: there are no stashes.'));
    return;
  }
  const index = await app.host.pick(
    list.map(s => ({ label: s.message, description: ago(s.time), icon: 'archive', value: s.index })),
    { title: opInfo('unstash').title, placeholder: t('Choose which stashed changes to work with') },
  );
  if (index === undefined) return;
  const action = await app.host.pick(
    [
      { label: t('Pop'), detail: t('Bring the changes back into your files and remove them from the shelf. The usual choice.'), icon: 'arrow-up', value: 'pop' },
      { label: t('Apply'), detail: t('Bring the changes back but keep a copy on the shelf (to apply on another branch too).'), icon: 'copy', value: 'apply' },
      { label: t('View Changes'), detail: t('Just look at what is inside.'), icon: 'diff', value: 'show' },
      { label: t('Delete'), detail: t('Throw the stashed changes away.'), icon: 'trash', value: 'drop' },
    ],
    { title: list.find(s => s.index === index)?.message, placeholder: t('What to do with this stash?') },
  );
  if (action === 'pop') await stashApply(app, repo, index, true);
  else if (action === 'apply') await stashApply(app, repo, index, false);
  else if (action === 'show') await stashShow(app, repo, index);
  else if (action === 'drop') await stashDrop(app, repo, index);
}
