import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { explain } from '../src/core/app';
import { GitError } from '../src/core/git/exec';
import { SEG_BOTTOM, SEG_FULL, SEG_TOP, layoutGraph } from '../src/core/graph';
import { commitFile, initRepo, makeApp, makeDir, sh, write } from './helpers';

test('status: branch, staged, unstaged, untracked, rename', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'first');
  commitFile(dir, 'b file.txt', 'b\n', 'second');
  write(dir, 'a.txt', 'changed\n');
  write(dir, 'new.txt', 'n\n');
  sh(dir, 'mv', 'b file.txt', 'renamed file.txt');
  const { repo } = await makeApp(dir);
  const st = repo.status!;
  assert.equal(st.head, 'main');
  assert.equal(st.state, 'none');
  const byPath = Object.fromEntries(st.files.map(f => [f.path, f]));
  assert.equal(byPath['a.txt'].y, 'M');
  assert.equal(byPath['a.txt'].x, '.');
  assert.equal(byPath['new.txt'].kind, 'untracked');
  assert.equal(byPath['renamed file.txt'].orig, 'b file.txt');
  assert.equal(byPath['renamed file.txt'].x, 'R');
});

test('stage / unstage, also before the first commit', async () => {
  const dir = initRepo();
  write(dir, 'x.txt', 'x\n');
  const { repo } = await makeApp(dir);
  await repo.stage(['x.txt']);
  assert.equal((await repo.loadStatus()).files[0].x, 'A');
  await repo.unstage(['x.txt']);
  assert.equal((await repo.loadStatus()).files[0].kind, 'untracked');
});

test('refs, log and details', async () => {
  const dir = initRepo();
  const c1 = commitFile(dir, 'a.txt', 'a\n', 'first');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  const c2 = commitFile(dir, 'b.txt', 'b\nb2\n', 'add b');
  sh(dir, 'tag', 'v1');
  const { repo } = await makeApp(dir);
  const names = repo.refs.map(r => `${r.kind}:${r.name}`).sort();
  assert.deepEqual(names, ['head:feature', 'head:main', 'tag:v1']);
  assert.equal(repo.refs.find(r => r.name === 'feature')!.current, true);
  const rows = await repo.log({ revs: ['HEAD', '--branches'], skip: 0, count: 10, order: 'date' });
  assert.deepEqual(rows.map(r => r[0]), [c2, c1]);
  assert.equal(rows[0][1], c1);
  assert.equal(rows[0][6], 'add b');
  const d = await repo.details(c2);
  assert.equal(d.subject, 'add b');
  assert.deepEqual(d.files, [{ path: 'b.txt', status: 'A', add: 2, del: 0 }]);
  const root = await repo.details(c1);
  assert.equal(root.files[0].path, 'a.txt');
  const filtered = await repo.log({ revs: ['HEAD'], text: 'ADD', skip: 0, count: 10, order: 'date' });
  assert.equal(filtered.length, 1);
});

test('log of an empty repository is empty, not an error', async () => {
  const dir = initRepo();
  const { repo } = await makeApp(dir);
  assert.deepEqual(await repo.log({ revs: ['HEAD', '--branches'], skip: 0, count: 10, order: 'date' }), []);
  assert.equal(repo.status!.oid, null);
});

test('discovers nested repositories and hides them from the parent status', async () => {
  const root = initRepo('root');
  commitFile(root, 'readme.md', 'r\n', 'root commit');
  const a = path.join(root, 'repos', 'alpha');
  const b = path.join(root, 'repos', 'beta');
  for (const d of [a, b]) {
    sh(root, 'init', '-q', '-b', 'main', d);
    commitFile(d, 'f.txt', 'f\n', 'nested commit');
  }
  write(root, 'loose.txt', 'l\n');
  const { app } = await makeApp(root);
  assert.deepEqual(app.repos.repos.map(r => r.info.rel), ['', 'repos/alpha', 'repos/beta']);
  assert.deepEqual(app.repos.repos.map(r => r.info.kind), ['root', 'nested', 'nested']);
  assert.deepEqual(app.repos.repos[0].status!.files.map(f => f.path), ['loose.txt']);
  assert.equal(app.repos.forPath(path.join(a, 'f.txt'))!.name, 'alpha');
});

test('finds the repository when a subfolder is opened', async () => {
  const root = initRepo('sub');
  commitFile(root, 'src/a.txt', 'a\n', 'c');
  const { app } = await makeApp(path.join(root, 'src'));
  assert.equal(app.repos.repos.length, 1);
  assert.equal(app.repos.repos[0].root, root.split(path.sep).join('/'));
});

test('operation state: merge conflict is detected with side names', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'base\n', 'base');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'a.txt', 'feature\n', 'feature change');
  sh(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'a.txt', 'main\n', 'main change');
  const { repo } = await makeApp(dir);
  let err: unknown;
  await repo.mutate(['merge', 'feature']).catch(e => (err = e));
  assert.ok(err instanceof GitError);
  assert.equal(explain(err).kind, 'conflict');
  const st = await repo.loadStatus();
  assert.equal(st.state, 'merge');
  assert.equal(st.stateInfo.theirs, 'feature');
  assert.equal(st.stateInfo.ours, 'main');
  assert.equal(st.files[0].kind, 'conflict');
});

test('graph: linear history stays in one lane', () => {
  const rows = layoutGraph([
    { hash: 'c', parents: ['b'] },
    { hash: 'b', parents: ['a'] },
    { hash: 'a', parents: [] },
  ]);
  assert.deepEqual(rows.map(r => r.col), [0, 0, 0]);
  assert.deepEqual(rows[0].segs, [0, 0, 0, SEG_BOTTOM]);
  assert.deepEqual(rows[1].segs, [0, 0, 0, SEG_TOP, 0, 0, 0, SEG_BOTTOM]);
  assert.deepEqual(rows[2].segs, [0, 0, 0, SEG_TOP]);
});

test('graph: merge opens a second lane and closes it at the fork point', () => {
  //  m (a1, b1) ; a1 -> base ; b1 -> base
  const rows = layoutGraph([
    { hash: 'm', parents: ['a1', 'b1'] },
    { hash: 'a1', parents: ['base'] },
    { hash: 'b1', parents: ['base'] },
    { hash: 'base', parents: [] },
  ]);
  assert.deepEqual(rows.map(r => r.col), [0, 0, 1, 0]);
  assert.equal(rows[0].width, 2);
  // b1's lane passes straight through the a1 row
  assert.ok(hasSeg(rows[1].segs, 1, 1, SEG_FULL));
  // b1 connects down into lane 0 (where base is expected)
  assert.ok(hasSeg(rows[2].segs, 1, 0, SEG_BOTTOM));
  assert.equal(rows[3].width, 1);
  assert.notEqual(rows[2].color, rows[1].color);
});

test('graph: two unrelated tips (multi-repo) get separate lanes', () => {
  const rows = layoutGraph([
    { hash: 'x2', parents: ['x1'] },
    { hash: 'y2', parents: ['y1'] },
    { hash: 'x1', parents: [] },
    { hash: 'y1', parents: [] },
  ]);
  assert.deepEqual(rows.map(r => r.col), [0, 1, 0, 1]);
});

function hasSeg(segs: number[], x1: number, x2: number, type: number): boolean {
  for (let i = 0; i < segs.length; i += 4) if (segs[i] === x1 && segs[i + 1] === x2 && segs[i + 3] === type) return true;
  return false;
}

test('explain: common git errors become friendly kinds', () => {
  const mk = (stderr: string) => explain(new GitError(['x'], 1, '', stderr)).kind;
  assert.equal(mk(' ! [rejected]        main -> main (fetch first)'), 'rejected');
  assert.equal(mk('error: Your local changes to the following files would be overwritten by checkout:'), 'dirty');
  assert.equal(mk('fatal: Authentication failed for https://x'), 'auth');
  assert.equal(mk("error: The branch 'x' is not fully merged."), 'unmerged');
  assert.equal(mk("fatal: Unable to create 'C:/r/.git/index.lock': File exists."), 'lock');
  assert.equal(mk('Author identity unknown\n*** Please tell me who you are.'), 'identity');
  assert.equal(mk('fatal: unable to access https://x: Could not resolve host: x'), 'network');
});

test('show: file content at a revision', async () => {
  const dir = initRepo();
  const c1 = commitFile(dir, 'a.txt', 'one\n', 'one');
  commitFile(dir, 'a.txt', 'two\n', 'two');
  const { repo } = await makeApp(dir);
  assert.equal((await repo.show(c1, 'a.txt'))!.toString(), 'one\n');
  assert.equal((await repo.show('HEAD', 'a.txt'))!.toString(), 'two\n');
  assert.equal(await repo.show('HEAD', 'missing.txt'), undefined);
});

test('worktree-style .git file is resolved', async () => {
  const main = initRepo('wt-main');
  commitFile(main, 'a.txt', 'a\n', 'c');
  const wt = makeDir('wt-linked');
  sh(main, 'worktree', 'add', '-q', '-b', 'side', path.join(wt, 'tree'));
  assert.ok(existsSync(path.join(wt, 'tree', '.git')));
  assert.ok(readFileSync(path.join(wt, 'tree', '.git'), 'utf8').startsWith('gitdir:'));
  const { repo } = await makeApp(path.join(wt, 'tree'));
  assert.equal(repo.status!.head, 'side');
  assert.equal(repo.status!.state, 'none');
});
