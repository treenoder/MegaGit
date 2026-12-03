import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { Git } from '../src/core/git/exec';
import { checkout, merge } from '../src/core/ops/branch';
import { commit } from '../src/core/ops/commit';
import { acceptSide, stashApply, stashSave } from '../src/core/ops/files';
import { cherryPick, revert, squash, undoCommit } from '../src/core/ops/history';
import { continueOp, recover } from '../src/core/ops/misc';
import { fetch, push, update } from '../src/core/ops/sync';
import { Tutorial } from '../src/core/tutorial/engine';
import { chapters, lessons } from '../src/core/tutorial/lessons';
import { Sandbox } from '../src/core/tutorial/sandbox';
import { gitEnv, makeApp, makeDir, sh } from './helpers';

// ------------------------------------------------------------------ every lesson, step by step

for (const lesson of lessons()) {
  test(`tutorial lesson "${lesson.id}": nothing is done after setup, each solution completes exactly its step`, async () => {
    const git = new Git('git');
    git.env = { ...gitEnv };
    const sb = new Sandbox(git, makeDir('sandbox'));
    await sb.prepare();
    const ctx = { sb, vars: (await lesson.setup(sb)) ?? {} };
    const passing = async () => {
      const out: number[] = [];
      for (const [i, s] of lesson.steps.entries()) if (s.check && (await s.check(ctx))) out.push(i);
      return out;
    };
    assert.ok(chapters().some(c => c.id === lesson.chapter), 'the lesson belongs to a chapter');
    assert.deepEqual(await passing(), [], 'no step is done right after setup');
    for (const [i, step] of lesson.steps.entries()) {
      assert.ok(step.check || step.signal || step.quiz, `step ${i + 1} can be completed`);
      if (step.check) assert.ok(step.solve, `step ${i + 1} has a reference solution`);
      if (step.quiz) assert.ok(step.quiz.answer < step.quiz.options.length);
      await step.solve?.(ctx);
      const ok = await passing();
      if (step.check) assert.ok(ok.includes(i), `step ${i + 1} is done after its solution`);
      assert.ok(ok.every(k => k <= i), `after step ${i + 1} no later step is done yet (done: ${ok.map(k => k + 1).join()})`);
    }
    await sb.destroy();
    assert.equal(existsSync(sb.root), false, 'the sandbox is removed');
  });
}

test('tutorial: lesson ids are unique', () => {
  const ids = lessons().map(l => l.id);
  assert.equal(new Set(ids).size, ids.length);
});

// ------------------------------------------------------------------ the engine, driven by MegaGit's own operations

async function makeTutorial() {
  const { app, host } = await makeApp();
  const base = makeDir('tutorial');
  const tutorial: Tutorial = new Tutorial({ app, base, rediscover: () => app.repos.discover(tutorial.folders() ?? [], 3, [], false) });
  const done = async () => {
    await tutorial.evaluate();
    return tutorial.state().done;
  };
  return { app, host, tutorial, base, done, repo: () => app.repos.repos[0] };
}

test('tutorial engine: sandbox mode shows only the practice project and leaves no traces', async () => {
  const outside = makeDir('workspace');
  sh(outside, 'init', '-q', '-b', 'main');
  const { app, host, tutorial, base, done } = await makeTutorial();
  const rediscover = () => app.repos.discover(tutorial.folders() ?? [outside], 3, [], !tutorial.active);
  (tutorial as unknown as { deps: { rediscover: () => Promise<void> } }).deps.rediscover = rediscover;
  await rediscover();
  assert.deepEqual(app.repos.repos.map(r => r.name), [path.basename(outside)]);
  const envBefore = { ...app.git.env };

  await tutorial.start('commit');
  assert.equal(tutorial.active, true);
  assert.equal(app.sandbox, true);
  assert.deepEqual(app.repos.repos.map(r => r.name), ['coffee-shop'], 'the workspace repository is hidden');
  assert.equal(tutorial.state().active, 'commit');
  assert.deepEqual(tutorial.state().done, [false, false, false]);

  // Doing two steps at once (edit + commit without looking at the diff) must not leave the user stuck.
  await tutorial.solve();
  assert.deepEqual(tutorial.state().done, [true, false, false]);
  assert.equal(await commit(app, { message: 'Raise the espresso price', amend: false, push: false }), true);
  assert.deepEqual(await done(), [true, true, true]);
  assert.deepEqual(tutorial.state().completed, ['commit']);
  assert.deepEqual(host.getState('messages', []), [], 'practice commit messages are not remembered');

  // Restart rebuilds the lesson from scratch.
  await tutorial.restart();
  assert.deepEqual(tutorial.state().done, [false, false, false]);
  assert.equal(app.repos.repos[0].status!.files.length, 0);

  await tutorial.exit();
  assert.equal(tutorial.active, false);
  assert.equal(app.sandbox, false);
  assert.deepEqual(app.git.env, envBefore, 'git environment is restored');
  assert.deepEqual(app.repos.repos.map(r => r.name), [path.basename(outside)], 'the workspace is back');
  assert.equal(existsSync(base), false, 'nothing is left on disk');
  assert.deepEqual(tutorial.state().completed, ['commit'], 'progress survives');

  await tutorial.resetAll();
  assert.deepEqual(tutorial.state().completed, []);
});

test('tutorial engine: closing the window while a lesson is open removes the sandbox at once', async () => {
  const { tutorial, base } = await makeTutorial();
  await tutorial.start('multi');
  assert.equal(existsSync(path.join(tutorial.root, 'coffee-shop', 'repos', 'api', '.git')), true);
  tutorial.dispose();
  assert.equal(existsSync(tutorial.root), false, 'the sandbox is removed synchronously');
  assert.equal(existsSync(base), false, 'and so is its empty parent folder');
});

test('tutorial engine: first lesson starts without a repository; signals and quiz answers complete steps', async () => {
  const { app, tutorial, done } = await makeTutorial();
  await tutorial.start('repo');
  assert.equal(app.repos.repos.length, 0);
  await tutorial.solve(); // git init
  assert.equal(app.repos.repos.length, 1, 'the new repository is discovered');
  assert.deepEqual(tutorial.state().done, [true, false, false]);
  assert.equal(await commit(app, { message: 'Initial commit', amend: false, push: false }), true);
  assert.deepEqual(await done(), [true, true, false]);
  app.host.showLog();
  assert.deepEqual(tutorial.state().done, [true, true, true]);

  await tutorial.start('history');
  tutorial.answer(0, 0);
  assert.equal(tutorial.state().wrong, 0);
  assert.deepEqual(tutorial.state().done, [false, false, false]);
  tutorial.answer(0, 1);
  assert.equal(tutorial.state().wrong, undefined);
  assert.deepEqual(tutorial.state().done, [true, false, false]);
  tutorial.answer(2, 0); // not the current step: ignored
  assert.deepEqual(tutorial.state().done, [true, false, false]);
  await tutorial.exit();
});

test('tutorial engine: lessons can be completed with the real operations', async () => {
  const { app, host, tutorial, done, repo } = await makeTutorial();
  const dir = () => tutorial.project!;

  await tutorial.start('undo-commit');
  await undoCommit(app, repo());
  assert.deepEqual(await done(), [true, false]);
  await repo().unstage(['passwords.txt']);
  await app.repos.refreshNow(repo(), false);
  assert.equal(await commit(app, { message: 'Update the menu', amend: false, push: false }), true);
  assert.deepEqual(await done(), [true, true]);

  await tutorial.start('amend');
  await repo().stage(['hours.txt']);
  assert.deepEqual(await done(), [true, false]);
  assert.equal(await commit(app, { message: 'Add opening hours', amend: true, push: false }), true);
  assert.deepEqual(await done(), [true, true]);

  await tutorial.start('conflict');
  await merge(app, repo(), 'feature/prices');
  assert.deepEqual(await done(), [true, false, false]);
  await acceptSide(app, repo(), ['menu.txt'], 'ours');
  assert.deepEqual(await done(), [true, true, false]);
  await continueOp(app, repo());
  assert.deepEqual(await done(), [true, true, true]);

  await tutorial.start('stash');
  await stashSave(app, repo());
  assert.deepEqual(await done(), [true, false, false]);
  await checkout(app, repo(), 'main');
  assert.deepEqual(await done(), [true, true, false]);
  await checkout(app, repo(), 'feature/tea');
  await stashApply(app, repo(), 0, true);
  assert.deepEqual(await done(), [true, true, true]);

  await tutorial.start('update');
  await fetch(app, [repo()]);
  assert.deepEqual(await done(), [true, false]);
  host.settings.updateMethod = 'merge';
  await update(app, [repo()]);
  assert.deepEqual(await done(), [true, true]);

  await tutorial.start('rejected');
  await push(app, [repo()]);
  assert.deepEqual(tutorial.state().done, [true, false, false], 'the rejection is noticed');
  await update(app, [repo()]);
  assert.deepEqual(await done(), [true, true, false]);
  await push(app, [repo()]);
  assert.deepEqual(await done(), [true, true, true]);

  await tutorial.start('revert');
  await revert(app, repo(), sh(dir(), 'rev-parse', 'HEAD^'));
  assert.deepEqual(await done(), [true, false]);
  await push(app, [repo()]);
  assert.deepEqual(await done(), [true, true]);

  await tutorial.start('cherry-pick');
  tutorial.answer(0, 1);
  await cherryPick(app, repo(), [sh(dir(), 'rev-parse', 'experiment^')]);
  assert.deepEqual(await done(), [true, true]);

  await tutorial.start('squash');
  await squash(app, repo(), sh(dir(), 'rev-list', '-3', 'HEAD').split('\n'));
  assert.deepEqual(await done(), [true, false]);
  await push(app, [repo()]);
  assert.deepEqual(await done(), [true, true]);

  await tutorial.start('recover');
  host.picks.push(items => items.find(i => /Add desserts/.test(i.label))!.value);
  await recover(app, repo());
  assert.deepEqual(await done(), [true, false]);

  await tutorial.start('multi');
  assert.deepEqual(app.repos.repos.map(r => r.name), ['coffee-shop', 'api', 'web'], 'nested repositories are found');
  assert.deepEqual(app.repos.repos.map(r => r.status!.files.map(f => f.path)), [['menu.txt'], ['server.js'], []], 'the parent does not list the nested repositories');
  tutorial.answer(0, 2);
  assert.equal(await commit(app, { message: 'Add delivery', amend: false, push: false }), true);
  assert.deepEqual(await done(), [true, true, false]);

  // The only complaints are the two the lessons provoke on purpose.
  assert.deepEqual(host.errors().filter(e => !/rejected|conflicts/i.test(e)), []);
  await tutorial.exit();
  assert.equal(existsSync(path.dirname(tutorial.root)), false, 'the sandbox folder is gone');
});
