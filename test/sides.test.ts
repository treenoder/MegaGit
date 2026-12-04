import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitWords, diffNames, stashWords } from '../src/core/sides';

const HASH = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const req = { repo: '/r', path: 'src/app.ts' };

test('diff sides: an uncommitted change is the last commit against your file', () => {
  assert.deepEqual(diffNames({ ...req, left: { ref: 'HEAD' }, right: 'working' }), {
    title: 'app.ts (Last commit → Your file)',
    left: 'Before: Last commit',
    right: 'After: Your file',
    both: 'Before: Last commit  →  After: Your file',
  });
});

test('diff sides: an empty side says why it is empty', () => {
  const added = diffNames({ ...req, left: 'empty', right: 'working' });
  assert.equal(added.title, 'app.ts (Did not exist → Your file)');
  assert.equal(added.left, 'Before: no such file');
  const deleted = diffNames({ ...req, left: { ref: 'HEAD' }, right: 'empty' });
  assert.equal(deleted.title, 'app.ts (Last commit → Deleted)');
  assert.equal(deleted.right, 'After: the file is deleted');
});

test('diff sides: the changes of a commit name the commit on both sides', () => {
  const n = diffNames({ ...req, left: { ref: HASH.replace('1', '9') }, right: { ref: HASH }, ...commitWords(HASH, req.path) });
  assert.deepEqual([n.title, n.left, n.right], ['app.ts (1a2b3c4d: before → after)', 'Before commit 1a2b3c4d', 'After commit 1a2b3c4d']);
  // A file the commit added: the left side is empty.
  const added = diffNames({ ...req, left: 'empty', right: { ref: HASH }, ...commitWords(HASH, req.path) });
  assert.equal(added.left, 'Before commit 1a2b3c4d — no such file');
});

test('diff sides: a comparison with a branch or a commit has no "before" and "after"', () => {
  assert.deepEqual(diffNames({ ...req, left: { ref: 'main' }, right: 'working', compare: true }), {
    title: 'app.ts (main ↔ Your file)',
    left: 'main',
    right: 'Your file',
    both: 'main  ↔  Your file',
  });
  const commit = diffNames({ ...req, left: { ref: HASH }, right: 'working', compare: true });
  assert.equal(commit.title, 'app.ts (Commit 1a2b3c4d ↔ Your file)');
  const missing = diffNames({ ...req, left: 'empty', right: 'working', compare: true, names: { left: 'main' } });
  assert.equal(missing.left, 'main — no such file');
});

test('diff sides: a stash and a revision with a suffix', () => {
  const n = diffNames({ ...req, left: { ref: HASH + '^1' }, right: { ref: HASH }, ...stashWords(req.path) });
  assert.deepEqual([n.title, n.left, n.right], ['app.ts (Stash: before → after)', 'Before: without the stashed changes', 'After: with the stashed changes']);
  assert.equal(diffNames({ ...req, left: { ref: HASH + '^1' }, right: { ref: HASH } }).title, 'app.ts (1a2b3c4d^1 → Commit 1a2b3c4d)');
});
