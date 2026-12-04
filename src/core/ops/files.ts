// Operations on files and uncommitted changes: rollback, ignore, delete, conflicts, stash.
import { promises as fs } from 'fs';
import * as path from 'path';
import { App } from '../app';
import { GitError, chunkPaths } from '../git/exec';
import { parseNameStatus } from '../git/parse';
import { uncommittedPatch } from '../git/patch';
import { Repo } from '../git/repo';
import { FileChange } from '../git/types';
import { DiffRequest, Fact, PickItem } from '../host';
import { t, tn } from '../i18n';
import { stashWords } from '../sides';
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
  // The very lines that are about to be deleted: nobody should have to confirm a loss they cannot see.
  const patch = hasHead ? await uncommittedPatch(repo, restore.flatMap(f => (f.orig ? [f.path, f.orig] : [f.path])), t('What will be rolled back')) : undefined;
  const res = await app.preview({
    op: 'rollback',
    title: tn(files.length, 'Rollback {n} file|Rollback {n} files'),
    danger: 2,
    intro: info.what,
    facts,
    patch,
    diagram: restore.length && !patch ? info.diagram : undefined,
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

/** A name written so that .gitignore takes it as it is, not as a pattern. */
function literal(name: string): string {
  return name.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, m => '\\ '.repeat(m.length));
}

export interface IgnoreChoice {
  /** Lines for .gitignore. */
  patterns: string[];
  label: string;
  detail: string;
  icon: string;
}

/**
 * What can be written to .gitignore for the chosen files (the path of a folder ends with "/"), or for one folder:
 * exactly what was chosen, the same name wherever it is, the extension, the folder around it.
 */
export function ignoreChoices(paths: string[], dir?: string): IgnoreChoice[] {
  const targets = dir ? [dir.replace(/\/+$/, '') + '/'] : [...new Set(paths)];
  const out: IgnoreChoice[] = [];
  const add = (patterns: string[], detail: string, icon: string, label?: string) => {
    // A line of .gitignore that starts with "#" is a comment, with "!" an exception.
    const lines = [...new Set(patterns.map(p => p.replace(/^[#!]/, '\\$&')))];
    if (lines.length && !out.some(c => c.patterns.join('\n') === lines.join('\n'))) out.push({ patterns: lines, label: label ?? lines.join('   '), detail, icon });
  };
  const isDir = (p: string) => p.endsWith('/');
  const clean = (p: string) => p.replace(/\/$/, '');
  const exact = (p: string) => '/' + literal(clean(p)) + (isDir(p) ? '/' : '');
  const byName = (p: string) => literal(path.posix.basename(clean(p))) + (isDir(p) ? '/' : '');
  const around = (parent: string) => {
    if (parent === '.') return;
    const name = path.posix.basename(parent);
    add(['/' + literal(parent) + '/'], t('The whole folder {0}', parent), 'folder');
    add([literal(name) + '/'], t('Any folder named {0}, wherever it is', name), 'folder-library');
  };
  if (!targets.length) return out;
  if (targets.length === 1) {
    const p = targets[0];
    const base = path.posix.basename(clean(p));
    if (isDir(p)) {
      add([exact(p)], t('Only this folder'), 'folder');
      add([byName(p)], t('Any folder named {0}, wherever it is', base), 'folder-library');
      return out;
    }
    const ext = path.posix.extname(base);
    add([exact(p)], t('Only this file'), 'file');
    add([byName(p)], t('Any file named {0}, in any folder', base), 'files');
    if (ext) add(['*' + literal(ext)], t('All files with the extension {0}, anywhere in the repository', ext), 'files');
    around(path.posix.dirname(p));
    return out;
  }
  const each = targets.map(exact);
  add(each, clip(each, 3).join('   '), 'file', t('Only the selected ({0} lines)', targets.length));
  const names = [...new Set(targets.map(byName))];
  add(names, t('Any file or folder with these names, wherever it is'), 'files', clip(names, 4).join('   '));
  const exts = new Set(targets.map(p => (isDir(p) ? '/' : path.posix.extname(clean(p)))));
  const ext = exts.size === 1 ? [...exts][0] : '';
  if (ext && ext !== '/') add(['*' + literal(ext)], t('All files with the extension {0}, anywhere in the repository', ext), 'files');
  const parents = new Set(targets.map(p => path.posix.dirname(clean(p))));
  if (parents.size === 1) around([...parents][0]);
  return out;
}

/**
 * Adds lines to .gitignore for the chosen files or for a folder. Files that are already in the repository are not
 * hidden by .gitignore, so they are taken out of the index too (after a preview) and stay on disk.
 */
export async function ignore(app: App, repo: Repo, paths: string[], dir?: string): Promise<void> {
  const choices = ignoreChoices(paths, dir);
  if (!choices.length) return;
  const choice = await app.host.pick(
    choices.map(c => ({ label: c.label, detail: c.detail, icon: c.icon, value: c })),
    { title: opInfo('ignore').title, placeholder: t('What should Git stop showing? (a line is added to .gitignore)') },
  );
  if (!choice) return;
  const file = repo.abs('.gitignore');
  const old = await fs.readFile(file, 'utf8').catch(() => undefined);
  const have = new Set((old ?? '').split(/\r?\n/));
  const fresh = choice.patterns.filter(p => !have.has(p));
  // Tracked files the new lines match. Asked in portions: a selection can be hundreds of files.
  const found = new Set<string>();
  for (let i = 0; i < choice.patterns.length; i += 100) {
    const res = await repo.read(['ls-files', '-z', '-c', '-i', ...choice.patterns.slice(i, i + 100).flatMap(p => ['-x', p])]);
    for (const p of res.stdout.split('\0')) if (p) found.add(p);
  }
  const tracked = [...found];
  const shown = clip(choice.patterns, 3).join(', ');
  if (!fresh.length && !tracked.length) {
    app.host.notify('info', app.label(repo) + t('Already in .gitignore: {0}', shown), [{ label: t('Open .gitignore'), run: () => app.host.openFile(file, true) }]);
    return;
  }
  if (tracked.length) {
    const res = await app.preview({
      op: 'ignore',
      title: t('Add to .gitignore and stop tracking'),
      danger: 1,
      required: true,
      intro: t('.gitignore hides only files Git does not track yet. What you chose is already in the repository, so it is taken out of the repository as well — **the files stay on your disk**.'),
      facts: [
        { kind: 'info', text: tn(tracked.length, 'Git stops tracking {n} file:|Git stops tracking {n} files:'), items: clip(tracked, 10) },
        { kind: 'ok', text: t('Nothing is deleted from your disk.') },
        { kind: 'warn', text: t('Your next commit removes these files from the repository: they appear in the Commit view as ticked deletions. When teammates update, the files are deleted from their folders.') },
      ],
      command: `git rm --cached -r -- ${clip(tracked, 3).join(' ')}`,
      undo: t('Press Undo in the notification that follows. Later: untick the deletions in the Commit view and remove the line from .gitignore.'),
      confirm: t('Add and Stop Tracking'),
    });
    if (!res) return;
  }
  const eol = old?.includes('\r\n') ? '\r\n' : '\n';
  const text = (old ?? '') + (old && !old.endsWith('\n') ? eol : '') + fresh.map(p => p + eol).join('');
  const ok = await app.run(t('Adding to .gitignore…'), repo, async () => {
    if (fresh.length) await fs.writeFile(file, text);
    if (tracked.length) await repo.untrack(tracked);
    return true;
  });
  await app.repos.refreshNow(repo, false);
  if (!ok) return;
  const undo = async (): Promise<void> => {
    await app.run(t('Undoing…'), repo, async () => {
      const now = fresh.length ? await fs.readFile(file, 'utf8').catch(() => undefined) : undefined;
      if (now !== undefined) {
        // The file may have been edited since: only the lines added here are taken out.
        const back = now === text ? old ?? '' : now.split(/\r?\n/).filter(l => !fresh.includes(l)).join(eol);
        if (old === undefined && !back.trim()) await fs.rm(file, { force: true });
        else await fs.writeFile(file, back);
      }
      if (tracked.length) await repo.unstage(tracked);
      return true;
    });
    await app.repos.refreshNow(repo, false);
  };
  const said = [
    fresh.length ? t('Added "{0}" to .gitignore. Commit the .gitignore file so the rule works for teammates too.', clip(fresh, 3).join(', ')) : '',
    tracked.length ? tn(tracked.length, '{n} file is no longer tracked and stays on your disk.|{n} files are no longer tracked and stay on your disk.') : '',
  ];
  app.host.notify('info', app.label(repo) + said.filter(Boolean).join(' '), [
    { label: t('Open .gitignore'), run: () => app.host.openFile(file, true) },
    { label: t('Undo'), run: undo },
  ]);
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
    ...stashWords(f.path),
  }));
  // Untracked files of the stash live in its third parent.
  const third = await repo.resolve(`${hash}^3`);
  if (third) {
    const ut = await repo.read(['ls-tree', '-r', '-z', '--name-only', third]);
    for (const p of ut.stdout.split('\0').filter(Boolean)) reqs.push({ repo: repo.root, path: p, left: 'empty', right: { ref: third }, ...stashWords(p) });
  }
  if (!reqs.length) {
    app.host.notify('info', t('This stash is empty.'));
    return;
  }
  app.host.openChanges(t('Stash: {0}', (await repo.stashes()).find(s => s.index === index)?.message ?? ref) + ` (${t('before → after')})`, reqs);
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

// ------------------------------------------------------------------ a file from another commit or branch

const revLabel = (repo: Repo, rev: string) => (repo.findRef(rev) ? rev : /^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 8) : rev);

/** Chooses a branch or tag of the repository. */
export async function pickRevision(app: App, repo: Repo, title: string): Promise<string | undefined> {
  const items: PickItem<string>[] = [];
  const add = (label: string, kind: string, icon: string) => {
    const refs = repo.refs.filter(r => r.kind === kind && !r.current);
    if (!refs.length) return;
    items.push({ label, separator: true });
    for (const r of kind === 'tag' ? refs.reverse() : refs) items.push({ label: r.name, description: r.hash.slice(0, 8), icon, value: r.name });
  };
  add(t('Local branches (on this computer)'), 'head', 'git-branch');
  add(t('Remote branches (on the server)'), 'remote', 'cloud');
  add(t('Tags'), 'tag', 'tag');
  if (!items.length) {
    app.host.notify('info', app.label(repo) + t('There is no other branch or tag to take the file from yet.'));
    return undefined;
  }
  return app.host.pick(items, { title, placeholder: t('Choose a branch or tag') });
}

/** Does the file in the working folder differ from its state in `rev`? undefined = the file does not exist in `rev`. */
async function differsFrom(repo: Repo, rev: string, relPath: string): Promise<boolean | undefined> {
  const there = await repo.read(['cat-file', '-e', `${rev}:${relPath}`], { ok: [1, 128], quiet: true });
  if (there.code !== 0) return undefined;
  const d = await repo.read(['diff', '--quiet', rev, '--', relPath], { ok: [1], quiet: true });
  return d.code === 1;
}

/** Shows how the file on disk differs from its state in another branch, tag or commit. */
export async function compareFileWith(app: App, repo: Repo, relPath: string, rev?: string): Promise<void> {
  rev ??= await pickRevision(app, repo, t('Compare {0} with…', relPath.split('/').pop() ?? relPath));
  if (!rev) return;
  const differs = await differsFrom(repo, rev, relPath);
  if (differs === false) {
    app.host.notify('info', t('No differences: your file is identical to the one in {0}.', revLabel(repo, rev)));
    return;
  }
  const label = revLabel(repo, rev);
  app.host.openDiff({
    repo: repo.root,
    path: relPath,
    left: differs === undefined ? 'empty' : { ref: rev },
    right: 'working',
    // Two versions side by side: neither is a "before" of the other.
    compare: true,
    title: `${relPath.split('/').pop()} (${differs === undefined ? `${label}: ${t('no such file')}` : label} ↔ ${t('Your file')})`,
    names: { left: label },
    pin: true,
  });
}

/**
 * Gives a file the content it has in another commit, branch or tag.
 * The result is an ordinary uncommitted change: it can be reviewed, committed or rolled back.
 */
export async function fileFromRevision(app: App, repo: Repo, relPath: string, rev?: string): Promise<void> {
  const name = relPath.split('/').pop() ?? relPath;
  rev ??= await pickRevision(app, repo, t('Get {0} from…', name));
  if (!rev) return;
  const label = revLabel(repo, rev);
  const differs = await differsFrom(repo, rev, relPath);
  if (differs === undefined) {
    app.host.notify('warn', app.label(repo) + t('{0} does not exist in {1}, so there is no version to take.', relPath, label));
    return;
  }
  if (!differs) {
    app.host.notify('info', app.label(repo) + t('Nothing to do: your {0} is already identical to the one in {1}.', name, label));
    return;
  }
  const dirty = repo.status?.files.some(f => f.path === relPath && f.kind !== 'untracked') ?? false;
  const facts: Fact[] = [
    { kind: 'info', text: t('Only this one file changes. Branches and commits stay as they are.') },
    { kind: 'ok', text: t('The result appears in the Commit view as a usual change: look at the diff, then commit it — or roll it back.') },
  ];
  if (dirty) facts.unshift({ kind: 'danger', text: t('Your uncommitted edits in `{0}` will be replaced and cannot be restored. Commit or stash them first if you need them.', relPath) });
  const res = await app.preview({
    op: 'fileFromRevision',
    title: t('Get {0} from {1}', name, label),
    danger: dirty ? 2 : 0,
    intro: t('The file **{0}** gets the content it has in **{1}**. This is the way to bring back an old version of one file, or to take one file from a colleague\'s branch without merging the whole branch.', relPath, label),
    facts,
    diagram: { type: 'zones', before: { work: [name], local: [`${name} @ ${label}`] }, after: { work: [`${name} @ ${label}`], local: [`${name} @ ${label}`] } },
    command: `git restore --source=${label} --worktree -- ${relPath}`,
    undo: dirty ? undefined : t('Rollback the file in the Commit view: it returns to the last commit.'),
    confirm: t('Get This Version'),
  });
  if (!res) return;
  const ok = await app.run(t('Getting {0} from {1}…', name, label), repo, async () => {
    await repo.mutate(['restore', `--source=${rev}`, '--worktree', '--', relPath]);
    return true;
  });
  if (!ok) return;
  app.host.notify('info', app.label(repo) + t('{0} now has the content from {1}. It is an uncommitted change.', name, label), [
    { label: t('Show Diff'), run: () => app.host.openDiff({ repo: repo.root, path: relPath, left: { ref: 'HEAD' }, right: 'working', pin: true }) },
    { label: t('Open Commit View'), run: () => app.host.showCommitView() },
  ]);
}

/** Takes back what one commit did to one file, leaving the rest of the commit in place. */
export async function revertFileChanges(app: App, repo: Repo, hash: string, relPath: string): Promise<void> {
  const name = relPath.split('/').pop() ?? relPath;
  const short = hash.slice(0, 8);
  const patch = (await repo.read(['show', '--format=', '--binary', '--no-color', '--no-ext-diff', hash, '--', relPath])).stdout;
  if (!patch.trim()) {
    app.host.notify('info', app.label(repo) + t('Commit {0} did not change {1}.', short, relPath));
    return;
  }
  const check = await repo.read(['apply', '-R', '--check', '--whitespace=nowarn', '-'], { input: patch, ok: [1, 128], quiet: true });
  if (check.code !== 0) {
    app.host.notify('warn', app.label(repo) + t('These lines of {0} were changed again after commit {1}, so its changes cannot be taken back automatically. Open the diff of the commit and edit the file by hand.', name, short), [
      { label: t('Open Current Version of File'), run: () => app.host.openFile(repo.abs(relPath), true) },
    ]);
    return;
  }
  const subject = await repo.subject(hash).catch(() => '');
  const res = await app.preview({
    op: 'revertFileChanges',
    title: t('Take back the changes of {0}', name),
    danger: 0,
    intro: t('Undoes what commit **{0}** did to **{1}** — and only to this file. Everything else from that commit stays. Later changes of the file are kept too.', short, relPath),
    facts: [
      { kind: 'info', text: t('Commit: {0}', subject || short) },
      { kind: 'ok', text: t('The result appears in the Commit view as a usual change: look at the diff, then commit it — or roll it back.') },
    ],
    command: `git show ${short} -- ${relPath} | git apply -R`,
    undo: t('Rollback the file in the Commit view (if it had no other uncommitted edits).'),
    confirm: t('Take Back'),
  });
  if (!res) return;
  const ok = await app.run(t('Taking back the changes…'), repo, async () => {
    await repo.mutate(['apply', '-R', '--whitespace=nowarn', '-'], { input: patch });
    return true;
  });
  if (ok) {
    app.host.notify('info', app.label(repo) + t('The changes of commit {0} in {1} are taken back. It is an uncommitted change.', short, name), [
      { label: t('Show Diff'), run: () => app.host.openDiff({ repo: repo.root, path: relPath, left: { ref: 'HEAD' }, right: 'working', pin: true }) },
    ]);
  }
}
