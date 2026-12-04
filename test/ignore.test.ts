import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { runAction } from '../src/core/actions';
import { ignoreChoices } from '../src/core/ops/files';
import { commitFile, initRepo, makeApp, sh, write } from './helpers';

const lines = (dir: string) => readFileSync(path.join(dir, '.gitignore'), 'utf8').split('\n').filter(Boolean);
const patterns = (paths: string[], dir?: string) => ignoreChoices(paths, dir).map(c => c.patterns.join(' '));

test('ignore: what is offered for a file, a folder and several files', () => {
  assert.deepEqual(patterns(['logs/today/debug.log']), ['/logs/today/debug.log', 'debug.log', '*.log', '/logs/today/', 'today/']);
  assert.deepEqual(patterns(['Makefile']), ['/Makefile', 'Makefile']);
  // An unversioned folder is one line of the Commit view; a folder of the tree is given by itself.
  assert.deepEqual(patterns(['web/node_modules/']), ['/web/node_modules/', 'node_modules/']);
  assert.deepEqual(patterns(['a/bin/x.dll', 'a/bin/y.dll'], 'a/bin/'), ['/a/bin/', 'bin/']);
  assert.deepEqual(patterns(['a/x.log', 'b/x.log', 'b/y.log']), ['/a/x.log /b/x.log /b/y.log', 'x.log y.log', '*.log']);
  assert.deepEqual(patterns(['out/a.js', 'out/b.map']), ['/out/a.js /out/b.map', 'a.js b.map', '/out/', 'out/']);
  // Names that would mean something else in .gitignore are written literally.
  assert.deepEqual(patterns(['#notes [draft].txt']), ['/#notes \\[draft\\].txt', '\\#notes \\[draft\\].txt', '*.txt']);
});

test('ignore: a new file by its name; asking again adds nothing', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'first');
  write(dir, 'sub/debug.log', 'x\n');
  write(dir, 'other/debug.log', 'y\n');
  const { app, host, repo } = await makeApp(dir);
  const file = { path: 'sub/debug.log', x: '?', y: '?', kind: 'untracked' as const };
  host.picks.push(items => items.find(i => i.label === 'debug.log')!.value);
  await runAction(app, 'ignore', { repo: repo.id, files: [file] });
  assert.deepEqual(lines(dir), ['debug.log']);
  assert.deepEqual(repo.status!.files.map(f => f.path), ['.gitignore']);
  assert.match(host.last(), /Added "debug.log"/);
  host.picks.push(items => items.find(i => i.label === 'debug.log')!.value);
  await runAction(app, 'ignore', { repo: repo.id, files: [file] });
  assert.deepEqual(lines(dir), ['debug.log']);
  assert.match(host.last(), /Already in \.gitignore/);
});

test('ignore: files that are in the repository leave it and stay on disk; Undo brings everything back', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'first');
  mkdirSync(path.join(dir, 'web/build'), { recursive: true });
  commitFile(dir, 'web/build/out.js', 'one\n', 'build output, committed by mistake');
  commitFile(dir, 'api/build/out.js', 'two\n', 'more of it');
  write(dir, 'web/build/out.js', 'changed\n');
  const { app, host, repo } = await makeApp(dir);
  host.picks.push(items => items.find(i => i.label === 'build/')!.value);
  await runAction(app, 'ignore', { repo: repo.id, files: repo.status!.files, dir: 'web/build/' });
  const spec = host.dialogs[host.dialogs.length - 1];
  assert.equal(spec.title, 'Add to .gitignore and stop tracking');
  assert.deepEqual(spec.facts![0].items, ['api/build/out.js', 'web/build/out.js']);
  assert.deepEqual(lines(dir), ['build/']);
  assert.equal(sh(dir, 'ls-files'), 'a.txt', 'both folders left the index');
  assert.equal(readFileSync(path.join(dir, 'web/build/out.js'), 'utf8'), 'changed\n', 'the file on disk is untouched');
  assert.ok(existsSync(path.join(dir, 'api/build/out.js')));
  assert.deepEqual(repo.status!.files.map(f => `${f.x}${f.y} ${f.path}`).sort(), ['.? .gitignore', 'D. api/build/out.js', 'D. web/build/out.js']);
  assert.match(host.last(), /2 files are no longer tracked/);

  const note = host.notes[host.notes.length - 1];
  await note.actions.find(a => a.label === 'Undo')!.run();
  assert.ok(!existsSync(path.join(dir, '.gitignore')), 'the file MegaGit created is gone');
  assert.equal(sh(dir, 'ls-files'), 'a.txt\napi/build/out.js\nweb/build/out.js');
  assert.deepEqual(repo.status!.files.map(f => `${f.x}${f.y} ${f.path}`), ['.M web/build/out.js']);
});

test('ignore: an existing .gitignore keeps its line ends; cancelling the preview changes nothing', async () => {
  const dir = initRepo();
  write(dir, '.gitignore', 'node_modules/\r\n*.tmp');
  commitFile(dir, 'secret.env', 'key\n', 'first');
  const { app, host, repo } = await makeApp(dir);
  host.answers.ignore = false;
  host.picks.push(items => items.find(i => i.label === '/secret.env')!.value);
  await runAction(app, 'ignore', { repo: repo.id, files: [{ path: 'secret.env', x: '.', y: 'M', kind: 'tracked' }] });
  assert.equal(readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'node_modules/\r\n*.tmp');
  delete host.answers.ignore;
  host.picks.push(items => items.find(i => i.label === '/secret.env')!.value);
  await runAction(app, 'ignore', { repo: repo.id, files: [{ path: 'secret.env', x: '.', y: 'M', kind: 'tracked' }] });
  assert.equal(readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'node_modules/\r\n*.tmp\r\n/secret.env\r\n');
  assert.equal(sh(dir, 'ls-files', 'secret.env'), '');
  assert.ok(existsSync(path.join(dir, 'secret.env')));
});
