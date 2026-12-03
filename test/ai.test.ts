import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { runAction } from '../src/core/actions';
import { DEFAULT_COMMIT_RULES, MESSAGE_FILE, agentPrompt, cleanMessage, conflictPrompt, cutDiff, generateMessage, stopWaiting } from '../src/core/ai';
import { merge } from '../src/core/ops/branch';
import { commitFile, initRepo, makeApp, sh, write } from './helpers';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Waits for the agent's file quickly in tests. */
const FAST = { everyMs: 15, forMs: 5000 };

test('ai: the default rules in the settings are the built-in ones', () => {
  const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
  assert.equal(pkg.contributes.configuration.properties['megagit.ai.commitMessagePrompt'].default, DEFAULT_COMMIT_RULES);
});

test('ai: a model answer is cleaned into a commit message', () => {
  assert.equal(cleanMessage('```\nfix: a\r\n\r\nbody\n```'), 'fix: a\n\nbody');
  assert.equal(cleanMessage('```text\nfix: a\n```\n'), 'fix: a');
  assert.equal(cleanMessage('  "fix: a"  '), 'fix: a');
  assert.equal(cleanMessage('Use "x" instead of "y"'), 'Use "x" instead of "y"', 'quotes inside a message stay');
  assert.equal(cleanMessage('fix `a` and `b`'), 'fix `a` and `b`');
});

test('ai: a huge diff is cut file by file', () => {
  const file = (name: string, n: number) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1,${n} @@\n` + Array.from({ length: n }, (_, i) => `+line ${i}\n`).join('');
  const patch = file('big.txt', 500) + file('small.txt', 3) + file('other.txt', 3);
  const cut = cutDiff(patch, 300, 500);
  assert.match(cut, /^diff --git a\/big\.txt/);
  assert.match(cut, /the rest of this file is cut/);
  assert.match(cut, /diff --git a\/small\.txt[\s\S]*\+line 2\n/, 'a small file after a big one is still there, whole');
  assert.match(cut, /1 more changed file\(s\) are not shown/);
  assert.ok(cut.length < 800);
  assert.equal(cutDiff(file('a.txt', 2)), file('a.txt', 2), 'a small diff is sent as is');
});

test('ai: the model writes the message from the ticked changes, by the rules from the settings', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'one\n', 'feat: first thing');
  write(dir, 'a.txt', 'one\nTICKED CHANGE\n');
  write(dir, 'b.txt', 'NOT TICKED\n');
  const { app, host, repo } = await makeApp(dir);
  await repo.stage(['a.txt']);
  await app.repos.refreshNow(repo, false);
  const got: string[] = [];
  app.onMessage.on(m => got.push(m));
  let prompt = '';
  host.model = p => {
    prompt = p;
    return '```\nfeat: second thing\n```';
  };
  host.settings['ai.commitMessagePrompt'] = 'Always start with a ticket number like ABC-1.';

  assert.equal(await generateMessage(app, 'my own notes'), 'model');
  assert.deepEqual(got, ['feat: second thing']);
  assert.match(prompt, /Always start with a ticket number like ABC-1\./);
  assert.doesNotMatch(prompt, /imperative mood/, 'the rules from the settings replace the built-in ones');
  assert.match(prompt, /\+TICKED CHANGE/);
  assert.doesNotMatch(prompt, /NOT TICKED/, 'only what goes into the commit is described');
  assert.match(prompt, /- feat: first thing/, 'recent messages show the style');
  assert.match(prompt, /my own notes/);
  assert.equal(host.agent.length, 0);

  // Nothing ticked: the commit takes everything, so everything is described, new files by name.
  await repo.unstage(['a.txt']);
  await app.repos.refreshNow(repo, false);
  host.settings['ai.commitMessagePrompt'] = '';
  await generateMessage(app);
  assert.match(prompt, /imperative mood/, 'built-in rules while the setting is empty');
  assert.match(prompt, /\+TICKED CHANGE/);
  assert.match(prompt, /New files: b\.txt/);
});

test('ai: without a model the agent is asked and its file becomes the message', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'one\n', 'first');
  write(dir, 'a.txt', 'two\n');
  const { app, host, repo } = await makeApp(dir);
  await repo.stage(['a.txt']);
  await app.repos.refreshNow(repo, false);
  const got: string[] = [];
  app.onMessage.on(m => got.push(m));
  const file = path.join(dir, MESSAGE_FILE);
  writeFileSync(file, 'a stale answer of an earlier request');

  assert.equal(await generateMessage(app, '', FAST), 'agent');
  assert.equal(host.agent.length, 1);
  assert.ok(host.agent[0].includes(file), 'the agent is told where to save the message');
  assert.match(host.agent[0], /git diff --cached/);
  assert.match(host.agent[0], /Do not run `git commit`/);
  assert.match(host.last(), /agent chat/);
  assert.equal(existsSync(file), false, 'an old answer is not taken for the new one');

  // The agent saves the file: it is hidden from Git, read into the commit box and removed.
  writeFileSync(file, 'fix: say two\r\n\r\nBecause one was wrong.\n');
  assert.equal(sh(dir, 'status', '--porcelain', '--untracked-files=all'), 'M  a.txt', 'the file never shows up as a change');
  for (let i = 0; i < 200 && !got.length; i++) await sleep(15);
  assert.deepEqual(got, ['fix: say two\n\nBecause one was wrong.']);
  assert.equal(existsSync(file), false);
  assert.match(host.last(), /agent wrote the commit message/);
  // Asking twice does not add the ignore line twice.
  await generateMessage(app, '', FAST);
  stopWaiting();
  assert.equal(readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8').split('\n').filter(l => l === '/' + MESSAGE_FILE).length, 1);

  // "Only a model" in the settings: nothing is sent anywhere without asking.
  host.settings['ai.commitMessageVia'] = 'model';
  assert.equal(await generateMessage(app, '', FAST), 'none');
  assert.equal(host.agent.length, 2);
  assert.match(host.last(), /no language model/);
  // "Always the agent": the model is not asked even when there is one.
  host.settings['ai.commitMessageVia'] = 'agent';
  host.model = () => assert.fail('the model must not be asked');
  assert.equal(await generateMessage(app, '', FAST), 'agent');
  stopWaiting();

  // No changes at all: nothing to describe.
  sh(dir, 'reset', '-q', '--hard');
  await app.repos.refreshNow(repo, false);
  assert.equal(await generateMessage(app, '', FAST), 'none');
  assert.match(host.last(), /no changes yet/);
});

test('ai: prompts for the agent', () => {
  const one = agentPrompt('RULES', [{ root: '/w/shop', staged: false }], '', '/w/shop/' + MESSAGE_FILE);
  assert.match(one, /Repository: \/w\/shop/);
  assert.match(one, /git diff HEAD/);
  assert.doesNotMatch(one, /notes about the change/);
  const two = agentPrompt('RULES', [{ root: '/w/shop', staged: true }, { root: '/w/shop/repos/api', staged: true }], 'draft', '/w/shop/' + MESSAGE_FILE);
  assert.match(two, /one message for the commits in all of them/);
  assert.match(two, /- \/w\/shop\/repos\/api/);
  assert.match(two, /in each repository folder/);

  const p = conflictPrompt({ root: '/w/shop', state: 'rebase', ours: 'main', theirs: 'feature', files: [{ path: 'a.txt', how: 'changed on both sides' }], extra: 'Run the tests afterwards.' });
  assert.match(p, /a rebase that moves the commits of "feature" onto "main"/);
  assert.match(p, /- a\.txt — changed on both sides/);
  assert.match(p, /Do not run `git add`/);
  assert.match(p, /My own rules for resolving conflicts:\nRun the tests afterwards\./);
});

test('ai: conflicts are handed to the agent with what is in progress', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'base\n', 'base');
  commitFile(dir, 'b.txt', 'base\n', 'base b');
  sh(dir, 'checkout', '-q', '-b', 'feature');
  commitFile(dir, 'a.txt', 'feature\n', 'feature change');
  sh(dir, 'rm', '-q', 'b.txt');
  sh(dir, 'commit', '-q', '-m', 'feature removes b');
  sh(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'a.txt', 'main\n', 'main change');
  commitFile(dir, 'b.txt', 'main b\n', 'main changes b');
  const { app, host, repo } = await makeApp(dir);

  await runAction(app, 'agentResolve', { repo: repo.id });
  assert.equal(host.agent.length, 0);
  assert.match(host.last(), /no conflicted files/);

  await merge(app, repo, 'feature');
  assert.equal(repo.status!.state, 'merge');
  await runAction(app, 'agentResolve', { repo: repo.id });
  assert.equal(host.agent.length, 1);
  const p = host.agent[0];
  assert.match(p, /a merge of "feature" into "main"/);
  assert.match(p, /Conflicted files \(2\):/);
  assert.match(p, /- a\.txt — changed on both sides/);
  assert.match(p, /- b\.txt — changed on the upper \(HEAD\) side, deleted on the other/);
  assert.match(host.last(), /agent chat.*Mark as Resolved/);
  // Nothing was done to the repository: the agent and the user do the rest.
  assert.equal(repo.status!.files.filter(f => f.kind === 'conflict').length, 2);

  // Only the chosen files (the menu of one file).
  await runAction(app, 'agentResolve', { repo: repo.id, files: repo.status!.files.filter(f => f.path === 'a.txt') });
  assert.match(host.agent[1], /Conflicted file:\n- a\.txt/);
  assert.doesNotMatch(host.agent[1], /b\.txt/);
});
