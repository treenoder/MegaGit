import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { checkout, deleteBranch, merge, newBranch, rebase } from '../src/core/ops/branch';
import { uncommittedPatch } from '../src/core/git/patch';
import { commit } from '../src/core/ops/commit';
import { acceptSide, rollback, stashApply, stashSave } from '../src/core/ops/files';
import { cherryPick, drop, reset, revert, reword, squash, undoCommit } from '../src/core/ops/history';
import { abortOp, continueOp, recover } from '../src/core/ops/misc';
import { push, update } from '../src/core/ops/sync';
import { commitFile, initRepo, makeApp, makeDir, sh, write } from './helpers';

const subjects = (dir: string, rev = 'HEAD') => sh(dir, 'log', '--format=%s', rev).split('\n');
const read = (dir: string, f: string) => readFileSync(path.join(dir, f), 'utf8');

test('commit: only ticked files are committed; nothing ticked asks to commit all', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'first');
  write(dir, 'a.txt', 'a2\n');
  write(dir, 'b.txt', 'b\n');
  const { app, host, repo } = await makeApp(dir);
  await repo.stage(['a.txt']);
  assert.equal(await commit(app, { message: 'change a', amend: false, push: false }), true);
  assert.deepEqual(subjects(dir), ['change a', 'first']);
  assert.deepEqual(repo.status!.files.map(f => f.path), ['b.txt']);
  assert.match(host.last(), /Committed 1 file to main/);
  // nothing ticked -> confirm -> commits everything
  assert.equal(await commit(app, { message: 'add b', amend: false, push: false }), true);
  assert.equal(repo.status!.files.length, 0);
  // empty message is refused
  write(dir, 'c.txt', 'c\n');
  await app.repos.refreshNow(repo, false);
  assert.equal(await commit(app, { message: '  ', amend: false, push: false }), false);
  assert.match(host.last(), /Write a commit message/);
});

test('commit: amend and undo commit', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'first');
  commitFile(dir, 'b.txt', 'b\n', 'secnd');
  const { app, repo } = await makeApp(dir);
  write(dir, 'c.txt', 'c\n');
  await repo.stage(['c.txt']);
  await commit(app, { message: 'second', amend: true, push: false });
  assert.deepEqual(subjects(dir), ['second', 'first']);
  assert.equal(sh(dir, 'show', '--name-only', '--format=', 'HEAD'), 'b.txt\nc.txt');
  let restored = '';
  app.onMessage.on(m => (restored = m));
  await undoCommit(app, repo);
  assert.deepEqual(subjects(dir), ['first']);
  assert.equal(restored, 'second');
  assert.deepEqual(repo.status!.files.map(f => `${f.x}${f.path}`), ['Ab.txt', 'Ac.txt']);
});

test('multi-repo commit: one message, every repository with ticked files', async () => {
  const root = initRepo('multi');
  commitFile(root, 'r.txt', 'r\n', 'root');
  const a = path.join(root, 'repos', 'a');
  sh(root, 'init', '-q', '-b', 'main', a);
  commitFile(a, 'f.txt', 'f\n', 'nested');
  write(root, 'r.txt', 'r2\n');
  write(a, 'f.txt', 'f2\n');
  const { app } = await makeApp(root);
  const [r0, r1] = app.repos.repos;
  await r0.stage(['r.txt']);
  await r1.stage(['f.txt']);
  await commit(app, { message: 'both', amend: false, push: false });
  assert.equal(subjects(root)[0], 'both');
  assert.equal(subjects(a)[0], 'both');
});

test('branches: new, checkout, smart checkout, delete with restore', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'first');
  const { app, host, repo } = await makeApp(dir);
  host.answers.newBranch = { name: 'feature', checkout: true };
  await newBranch(app, repo);
  assert.equal(repo.status!.head, 'feature');
  commitFile(dir, 'a.txt', 'feature\n', 'on feature');
  await app.repos.refreshNow(repo, true);
  await checkout(app, repo, 'main');
  assert.equal(repo.status!.head, 'main');
  // dirty file that clashes -> smart checkout carries it over (conflict here, so expect a warning but no data loss)
  write(dir, 'other.txt', 'mine\n');
  await app.repos.refreshNow(repo, true);
  await checkout(app, repo, 'feature');
  assert.equal(repo.status!.head, 'feature');
  assert.equal(read(dir, 'other.txt'), 'mine\n');
  await checkout(app, repo, 'main');
  // delete unmerged branch: dialog must warn about the lost commit
  await deleteBranch(app, repo, 'feature');
  const dlg = host.dialogs[host.dialogs.length - 1];
  assert.equal(dlg.danger, 2);
  assert.match(dlg.facts![0].text, /1 commit exists only in this branch/);
  assert.equal(repo.findRef('feature'), undefined);
  // the notification offers Restore
  const restore = host.notes[host.notes.length - 1].actions.find(a => a.label === 'Restore')!;
  await restore.run();
  assert.ok(repo.findRef('feature'));
});

test('merge: fast-forward and true merge with undo', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'f.txt', 'f\n', 'feature work');
  sh(dir, 'checkout', '-q', 'main');
  const { app, host, repo } = await makeApp(dir);
  await merge(app, repo, 'feature');
  assert.match(host.dialogs[0].facts![1].text, /simply moves forward/);
  assert.deepEqual(subjects(dir), ['feature work', 'base']);
  // undo brings main back
  await host.notes[host.notes.length - 1].actions.find(a => a.label === 'Undo')!.run();
  assert.deepEqual(subjects(dir), ['base']);
  commitFile(dir, 'm.txt', 'm\n', 'main work');
  await app.repos.refreshNow(repo, true);
  await merge(app, repo, 'feature');
  assert.equal(sh(dir, 'rev-list', '--count', '--merges', 'HEAD'), '1');
  await merge(app, repo, 'feature');
  assert.match(host.last(), /Nothing to merge/);
});

test('merge conflict: warn, resolve by accepting a side, continue', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'base\n', 'base');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'a.txt', 'feature\n', 'feature change');
  sh(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'a.txt', 'main\n', 'main change');
  const { app, host, repo } = await makeApp(dir);
  await merge(app, repo, 'feature');
  assert.match(host.errors()[0], /stopped because of conflicts/);
  assert.equal(repo.status!.state, 'merge');
  await continueOp(app, repo);
  assert.match(host.last(), /still has conflicts/);
  await acceptSide(app, repo, ['a.txt'], 'theirs');
  assert.equal(read(dir, 'a.txt'), 'feature\n');
  await continueOp(app, repo);
  assert.equal(repo.status!.state, 'none');
  assert.equal(sh(dir, 'rev-list', '--count', '--merges', 'HEAD'), '1');
});

test('abort returns to the state before the operation', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'base\n', 'base');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'a.txt', 'feature\n', 'feature change');
  sh(dir, 'checkout', '-q', 'main');
  const head = commitFile(dir, 'a.txt', 'main\n', 'main change');
  const { app, repo } = await makeApp(dir);
  await merge(app, repo, 'feature');
  await abortOp(app, repo);
  assert.equal(repo.status!.state, 'none');
  assert.equal(repo.status!.oid, head);
  assert.equal(read(dir, 'a.txt'), 'main\n');
});

test('rebase onto main, with autostash of local edits', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'f.txt', 'f\n', 'feature work');
  sh(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'm.txt', 'm\n', 'main work');
  sh(dir, 'checkout', '-q', 'feature');
  write(dir, 'f.txt', 'local edit\n');
  const { app, host, repo } = await makeApp(dir);
  await rebase(app, repo, 'main');
  assert.deepEqual(subjects(dir), ['feature work', 'main work', 'base']);
  assert.equal(read(dir, 'f.txt'), 'local edit\n');
  assert.match(host.dialogs[0].facts![0].text, /1 commit of `feature` will be re-created/);
});

test('history rewrite: reword in the middle, squash, drop', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'one');
  const c2 = commitFile(dir, 'b.txt', 'b\n', 'twoo');
  const c3 = commitFile(dir, 'c.txt', 'c\n', 'three');
  const c4 = commitFile(dir, 'd.txt', 'd\n', 'four');
  const { app, host, repo } = await makeApp(dir);
  host.answers.reword = { message: 'two' };
  await reword(app, repo, c2);
  assert.deepEqual(host.errors(), []);
  assert.deepEqual(subjects(dir), ['four', 'three', 'two', 'one']);
  // squash the two newest (hashes changed after the rebase)
  const [n4, n3] = sh(dir, 'log', '--format=%H', '-n2').split('\n');
  assert.notEqual(n4, c4);
  assert.notEqual(n3, c3);
  host.answers.squash = { message: 'three and four' };
  await squash(app, repo, [n4, n3]);
  assert.deepEqual(host.errors(), []);
  assert.deepEqual(subjects(dir), ['three and four', 'two', 'one']);
  assert.ok(existsSync(path.join(dir, 'c.txt')) && existsSync(path.join(dir, 'd.txt')));
  // drop "two"
  const two = sh(dir, 'rev-parse', 'HEAD~1');
  await drop(app, repo, two);
  assert.deepEqual(subjects(dir), ['three and four', 'one']);
  assert.ok(!existsSync(path.join(dir, 'b.txt')));
  // reword HEAD keeps staged files out of the commit
  write(dir, 'staged.txt', 's\n');
  await repo.stage(['staged.txt']);
  host.answers.reword = { message: 'final' };
  await reword(app, repo, sh(dir, 'rev-parse', 'HEAD'));
  assert.equal(subjects(dir)[0], 'final');
  assert.equal(sh(dir, 'status', '--porcelain'), 'A  staged.txt');
});

test('reset modes and recover via reflog', async () => {
  const dir = initRepo();
  const c1 = commitFile(dir, 'a.txt', 'a\n', 'one');
  commitFile(dir, 'b.txt', 'b\n', 'two');
  const c3 = commitFile(dir, 'c.txt', 'c\n', 'three');
  const { app, host, repo } = await makeApp(dir);
  host.answers.reset = { mode: 'hard' };
  await reset(app, repo, c1);
  assert.deepEqual(subjects(dir), ['one']);
  const dlg = host.dialogs[0];
  assert.match(dlg.facts![0].text, /2 commits will leave branch `main`/);
  assert.equal(dlg.variants!.cases.hard.danger, 2);
  // recover: pick the reflog entry of commit "three"
  host.picks.push(items => items.find(i => i.detail?.includes('three'))!.value);
  await recover(app, repo);
  assert.equal(repo.status!.oid, c3);
  assert.ok(existsSync(path.join(dir, 'c.txt')));
});

test('cherry-pick and revert', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  const f1 = commitFile(dir, 'f1.txt', '1\n', 'f1');
  const f2 = commitFile(dir, 'f2.txt', '2\n', 'f2');
  sh(dir, 'checkout', '-q', 'main');
  const { app, repo } = await makeApp(dir);
  await cherryPick(app, repo, [f2, f1]);
  assert.deepEqual(subjects(dir), ['f2', 'f1', 'base']);
  await revert(app, repo, sh(dir, 'rev-parse', 'HEAD'));
  assert.equal(subjects(dir)[0], 'Revert "f2"');
  assert.ok(!existsSync(path.join(dir, 'f2.txt')));
});

test('cherry-pick of several commits: a conflict in the middle keeps the rest of the series', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  const f1 = commitFile(dir, 'f1.txt', '1\n', 'f1');
  const f2 = commitFile(dir, 'a.txt', 'feature\n', 'f2');
  const f3 = commitFile(dir, 'f3.txt', '3\n', 'f3');
  sh(dir, 'checkout', '-q', 'main');
  const mine = commitFile(dir, 'a.txt', 'mine\n', 'mine');
  const { app, host, repo } = await makeApp(dir);

  // f1 is copied, f2 collides. Abort takes back everything, the copied f1 included.
  await cherryPick(app, repo, [f3, f1, f2]);
  assert.match(host.errors()[0], /conflict/i);
  assert.equal(repo.status!.state, 'cherry-pick');
  assert.deepEqual(subjects(dir), ['f1', 'mine', 'base']);
  await abortOp(app, repo);
  assert.equal(repo.status!.state, 'none');
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), mine);

  // Continue goes on with the commits that were still waiting.
  await cherryPick(app, repo, [f1, f2, f3]);
  await acceptSide(app, repo, ['a.txt'], 'theirs');
  await continueOp(app, repo);
  assert.equal(repo.status!.state, 'none');
  assert.deepEqual(subjects(dir), ['f3', 'f2', 'f1', 'mine', 'base']);
  assert.ok(existsSync(path.join(dir, 'f3.txt')));

  // The stopped commit is made by hand in the Commit view: the rest is still waiting, and the banner says so.
  sh(dir, 'reset', '-q', '--hard', mine);
  await app.repos.refreshNow(repo, true);
  await cherryPick(app, repo, [f1, f2, f3]);
  await acceptSide(app, repo, ['a.txt'], 'theirs');
  assert.equal(await commit(app, { message: 'f2 by hand', amend: false, push: false }), true);
  assert.equal(repo.status!.state, 'cherry-pick', 'git still has f3 queued');
  await continueOp(app, repo);
  assert.equal(repo.status!.state, 'none');
  assert.deepEqual(subjects(dir), ['f3', 'f2 by hand', 'f1', 'mine', 'base']);
});

test('rollback: restores edits, keeps added files as unversioned, trashes untracked', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  commitFile(dir, 'del.txt', 'd\n', 'second');
  write(dir, 'a.txt', 'edited\n');
  write(dir, 'added.txt', 'new\n');
  write(dir, 'junk.txt', 'junk\n');
  sh(dir, 'add', 'added.txt');
  sh(dir, 'rm', '-q', 'del.txt');
  const { app, host, repo } = await makeApp(dir);
  await rollback(app, repo, repo.status!.files);
  assert.equal(read(dir, 'a.txt'), 'a\n');
  assert.equal(read(dir, 'del.txt'), 'd\n');
  assert.equal(read(dir, 'added.txt'), 'new\n');
  assert.ok(!existsSync(path.join(dir, 'junk.txt')));
  assert.equal(host.dialogs[0].danger, 2);
  assert.deepEqual(repo.status!.files.map(f => `${f.kind}:${f.path}`), ['untracked:added.txt']);
  // The dialog shows the very lines that are lost, not only the names of the files.
  const patch = host.dialogs[0].patch!;
  assert.deepEqual(patch.files.map(f => f.path).sort(), ['a.txt', 'del.txt']);
  const a = patch.files.find(f => f.path === 'a.txt')!;
  assert.deepEqual(a.lines, [{ sign: '@', text: '1' }, { sign: '-', text: 'a' }, { sign: '+', text: 'edited' }]);
  const del = patch.files.find(f => f.path === 'del.txt')!;
  assert.equal(del.deleted, true);
  assert.deepEqual(del.lines.filter(l => l.sign === '-').map(l => l.text), ['d']);
  assert.equal(patch.more, 0);
});

test('rollback preview: a long change is cut, binary and renamed files are named', async () => {
  const dir = initRepo();
  commitFile(dir, 'long.txt', Array.from({ length: 300 }, (_, i) => 'line ' + i).join('\n') + '\n', 'long');
  commitFile(dir, 'old-name.txt', 'one\ntwo\nthree\nfour\nfive\n', 'to rename');
  write(dir, 'pic.bin', 'a\0b');
  sh(dir, 'add', 'pic.bin');
  sh(dir, 'commit', '-q', '-m', 'binary');
  write(dir, 'long.txt', Array.from({ length: 300 }, (_, i) => 'changed ' + i).join('\n') + '\n');
  write(dir, 'pic.bin', 'a\0c');
  sh(dir, 'mv', 'old-name.txt', 'new-name.txt');
  const { repo } = await makeApp(dir);
  const patch = (await uncommittedPatch(repo, ['long.txt', 'pic.bin', 'new-name.txt', 'old-name.txt'], 'title'))!;
  const long = patch.files.find(f => f.path === 'long.txt')!;
  assert.equal(long.lines.length, 80);
  assert.equal(long.lines.length - 1 + long.more, 600, 'every line is either shown or counted');
  assert.equal(patch.files.find(f => f.path === 'pic.bin')!.binary, true);
  assert.equal(patch.files.find(f => f.path === 'new-name.txt')!.from, 'old-name.txt');
  assert.equal(await uncommittedPatch(repo, [], 'title'), undefined);
});

test('stash and unstash', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  write(dir, 'a.txt', 'wip\n');
  write(dir, 'new.txt', 'n\n');
  const { app, host, repo } = await makeApp(dir);
  host.answers.stash = { message: 'my wip', untracked: true };
  await stashSave(app, repo);
  assert.equal(repo.status!.files.length, 0);
  assert.equal(repo.status!.stashes, 1);
  assert.equal((await repo.stashes())[0].message, 'On main: my wip');
  await stashApply(app, repo, 0, true);
  assert.equal(read(dir, 'a.txt'), 'wip\n');
  assert.equal(repo.status!.stashes, 0);
  assert.equal(repo.status!.files.length, 2);
});

test('push, rejected push explanation, update (merge) and update (rebase)', async () => {
  const remote = makeDir('remote');
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  const mine = initRepo('mine');
  commitFile(mine, 'a.txt', 'a\n', 'base');
  sh(mine, 'remote', 'add', 'origin', remote);
  const { app, host, repo } = await makeApp(mine);
  // first push creates the upstream
  await push(app, [repo]);
  assert.deepEqual(host.errors(), []);
  assert.match(host.dialogs[0].list!.items[0].label, /main → origin\/main/);
  assert.equal(repo.status!.upstream, 'origin/main');
  await push(app, [repo]);
  assert.match(host.last(), /Nothing to push/);
  // a teammate pushes
  const mate = makeDir('mate');
  sh(mate, 'clone', '-q', remote, '.');
  commitFile(mate, 'mate.txt', 'm\n', 'mate work');
  sh(mate, 'push', '-q');
  // my push is rejected
  commitFile(mine, 'mine.txt', 'x\n', 'my work');
  await app.repos.refreshNow(repo, true);
  await push(app, [repo]);
  assert.match(host.errors()[0], /Push was rejected/);
  // update with merge
  await update(app, [repo]);
  assert.equal(sh(mine, 'rev-list', '--count', '--merges', 'HEAD'), '1');
  assert.ok(existsSync(path.join(mine, 'mate.txt')));
  await push(app, [repo]);
  assert.equal(repo.status!.ahead, 0);
  // update with rebase keeps history linear
  commitFile(mate, 'mate2.txt', 'm\n', 'mate work 2');
  sh(mate, 'pull', '-q', '--no-rebase', '--no-edit');
  sh(mate, 'push', '-q');
  commitFile(mine, 'mine2.txt', 'x\n', 'my work 2');
  write(mine, 'a.txt', 'dirty\n');
  host.settings.updateMethod = 'rebase';
  const mergesBefore = sh(mine, 'rev-list', '--count', '--merges', 'HEAD');
  await app.repos.refreshNow(repo, true);
  await update(app, [repo]);
  assert.equal(subjects(mine)[0], 'my work 2');
  assert.equal(sh(mine, 'rev-list', '--count', '--merges', 'HEAD'), String(+mergesBefore + 1));
  assert.equal(read(mine, 'a.txt'), 'dirty\n');
});

test('push: a server whose name has a slash, and a branch that follows a local branch', async () => {
  const remote = makeDir('remote');
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  const mine = initRepo('mine');
  commitFile(mine, 'a.txt', 'a\n', 'base');
  sh(mine, 'remote', 'add', 'team/server', remote);
  sh(mine, 'push', '-q', '-u', 'team/server', 'main');
  commitFile(mine, 'b.txt', 'b\n', 'more');
  const { app, host, repo } = await makeApp(mine);
  assert.equal(repo.status!.upstream, 'team/server/main');
  await push(app, [repo]);
  assert.deepEqual(host.errors(), []);
  assert.match(host.dialogs[0].list!.items[0].label, /main → team\/server\/main/);
  assert.equal(sh(remote, 'log', '--format=%s', '-1', 'main'), 'more');

  // `git branch --track topic main`: the upstream is a branch on this computer, not on a server.
  sh(mine, 'checkout', '-q', '--track', '-b', 'topic', 'main');
  commitFile(mine, 'c.txt', 'c\n', 'topic work');
  await app.repos.refreshNow(repo, true);
  assert.equal(repo.status!.upstream, 'main');
  await push(app, [repo]);
  assert.deepEqual(host.errors(), []);
  assert.match(host.dialogs[1].list!.items[0].label, /topic → team\/server\/topic/);
  assert.equal(sh(remote, 'log', '--format=%s', '-1', 'topic'), 'topic work');
});
