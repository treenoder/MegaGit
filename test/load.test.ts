// How a project with many repositories is read: a bounded queue, changed files first, an honest "updating" state and a cache.
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { Git } from '../src/core/git/exec';
import { RepoManager, StatusCache } from '../src/core/git/manager';
import { RepoStatus } from '../src/core/git/types';
import { CommitBackend, RepoState } from '../src/core/views/commit';
import { commitFile, gitEnv, initRepo, makeApp, sh, write } from './helpers';

/** A root repository with `n` nested ones, each with one uncommitted change. */
function project(n: number): string {
  const root = initRepo('many');
  commitFile(root, 'root.txt', 'root\n', 'root');
  for (let i = 0; i < n; i++) {
    const dir = path.join(root, 'repos', 'svc' + i);
    sh(root, 'init', '-q', '-b', 'main', dir);
    commitFile(dir, 'a.txt', 'a\n', 'first');
    write(dir, 'a.txt', 'changed\n');
  }
  return root;
}

/** A git that records which commands ran and how many at once. */
function spyGit(): { git: Git; log: string[]; peak: () => number } {
  const git = new Git('git');
  git.env = gitEnv;
  const log: string[] = [];
  let live = 0;
  let peak = 0;
  const run = git.run.bind(git);
  git.run = async (cwd, args, opts) => {
    log.push(args[0]);
    peak = Math.max(peak, ++live);
    try {
      return await run(cwd, args, opts);
    } finally {
      live--;
    }
  };
  return { git, log, peak: () => peak };
}

function memoryCache(): StatusCache & { saved: Record<string, RepoStatus>; saves: number } {
  const c = {
    saved: {} as Record<string, RepoStatus>,
    saves: 0,
    load: () => c.saved,
    save: (all: Record<string, RepoStatus>) => {
      c.saved = JSON.parse(JSON.stringify(all));
      c.saves++;
    },
  };
  return c;
}

test('load: a bounded number of git processes, changed files before branches', async () => {
  const root = project(7);
  const { git, log, peak } = spyGit();
  const mgr = new RepoManager(git, { untracked: () => 'all', active: () => true, parallel: 2 });
  const busy: boolean[] = [];
  mgr.onBusy.on(r => busy.push(mgr.isBusy(r)));
  await mgr.discover([root], 3);

  assert.equal(mgr.repos.length, 8);
  assert.ok(peak() <= 2, `at most 2 git processes at once, saw ${peak()}`);
  // First look: every repository shows its changes before any list of branches is read.
  assert.deepEqual(log.slice(0, 8), Array(8).fill('status'));
  assert.equal(log.filter(c => c === 'for-each-ref').length, 8);
  assert.ok(mgr.repos.slice(1).every(r => r.status!.files.length === 1 && r.refs.length === 1));
  // Every repository was "updating" and is not any more.
  assert.equal(busy.filter(Boolean).length, 8);
  assert.equal(busy.filter(b => !b).length, 8);
  assert.ok(mgr.repos.every(r => !mgr.isBusy(r) && !mgr.isStale(r)));
  mgr.dispose();
});

test('load: a routine re-scan that finds the same repositories reads nothing again', async () => {
  const root = project(2);
  const { git, log } = spyGit();
  const mgr = new RepoManager(git, { untracked: () => 'all', active: () => true });
  let rebuilt = 0;
  mgr.onRepos.on(() => rebuilt++);
  await mgr.discover([root], 3);
  const before = log.length;
  const first = mgr.repos[0];

  await mgr.discover([root], 3, [], true, true);
  assert.equal(log.length, before, 'no git command ran');
  assert.equal(rebuilt, 1, 'views are not rebuilt');
  assert.equal(mgr.repos[0], first, 'the repositories stay the same objects');

  // A new repository appears: now the set has changed and everything is read.
  sh(root, 'init', '-q', '-b', 'main', path.join(root, 'repos', 'extra'));
  await mgr.discover([root], 3, [], true, true);
  assert.equal(rebuilt, 2);
  assert.equal(mgr.repos.length, 4);
  assert.ok(log.length > before);
  // An explicit discover (Rescan, the tutorial rebuilding its project in place) always reads again.
  const n = log.length;
  await mgr.discover([root], 3);
  assert.ok(log.length > n);
  mgr.dispose();
});

test('load: a re-scan while repositories are still being read does not leave the new list unread', async () => {
  const root = project(2);
  const { git } = spyGit();
  const mgr = new RepoManager(git, { untracked: () => 'all', active: () => true, parallel: 1 });
  const told: boolean[] = [];
  mgr.onStatus.on(r => told.push(mgr.repos.includes(r)));
  // The window has just opened and a setting changes at once: the second scan starts before the first has read anything.
  const first = mgr.discover([root], 3);
  const second = mgr.discover([root], 3);
  await Promise.all([first, second]);

  assert.equal(mgr.repos.length, 3);
  for (const r of mgr.repos) {
    assert.ok(r.status, `${r.name}: the repository on screen has its status`);
    assert.equal(mgr.isStale(r), false);
    assert.equal(mgr.isBusy(r), false);
  }
  assert.ok(mgr.repos.slice(1).every(r => r.status!.files.length === 1 && r.refs.length === 1));
  assert.ok(told.length > 0 && told.every(Boolean), 'views hear only about the repositories they show');
  mgr.dispose();
});

test('load: the last session is shown at once, marked as not confirmed, then replaced', async () => {
  const root = project(2);
  const cache = memoryCache();
  const one = new RepoManager(spyGit().git, { untracked: () => 'all', active: () => true, cache });
  await one.discover([root], 3);
  assert.equal(cache.saves, 0, 'not written on every change');
  one.dispose(); // the window closes
  assert.equal(cache.saves, 1);
  const svc0 = one.repos[1].root;
  assert.deepEqual(cache.saved[svc0].files.map(f => f.path), ['a.txt']);

  // Meanwhile, outside the IDE, the change is committed. The next session starts from the remembered state.
  sh(svc0, 'commit', '-q', '-am', 'done elsewhere');
  const two = new RepoManager(spyGit().git, { untracked: () => 'all', active: () => true, cache });
  let atOnce: { files: number; stale: boolean } | undefined;
  two.onRepos.on(() => (atOnce = { files: two.repos[1].status?.files.length ?? -1, stale: two.isStale(two.repos[1]) }));
  await two.discover([root], 3);
  assert.deepEqual(atOnce, { files: 1, stale: true }, 'the remembered change is on screen before git answers');
  assert.equal(two.repos[1].status!.files.length, 0, 'and it is corrected by what git says');
  assert.equal(two.isStale(two.repos[1]), false);
  two.dispose();
});

test('load: ready() waits for the first real status of a remembered repository', async () => {
  const root = project(1);
  const cache = memoryCache();
  const one = new RepoManager(spyGit().git, { untracked: () => 'all', active: () => true, cache });
  await one.discover([root], 3);
  one.dispose();
  write(path.join(root, 'repos', 'svc0'), 'b.txt', 'new\n');

  const two = new RepoManager(spyGit().git, { untracked: () => 'all', active: () => true, cache, parallel: 1 });
  let seen = -1;
  two.onRepos.on(() => void two.ready(two.repos[1]).then(() => (seen = two.repos[1].status!.files.length)));
  await two.discover([root], 3);
  await two.ready(two.repos[1]);
  assert.equal(seen, 2, 'ready() resolved only with the status git gave (a.txt and the new b.txt)');
  two.dispose();
});

test('load: the Commit view is told what is being read and what is remembered', async () => {
  const root = project(1);
  const { app, repo } = await makeApp(root);
  const events: [string, unknown][] = [];
  const backend = new CommitBackend(app, (e, d) => events.push([e, d]));
  const init = backend.init();
  assert.deepEqual(init.repos.map(r => [r.busy, r.stale]), [[false, false], [false, false]]);

  await app.repos.refreshNow(repo, false);
  const busy = events.filter(e => e[0] === 'busy').map(e => (e[1] as { id: number; busy: boolean }).busy);
  assert.deepEqual(busy, [true, false]);
  const status = events.filter(e => e[0] === 'status').pop()![1] as RepoState;
  assert.equal(status.busy, false, 'the status that arrives is the final word: nothing is being read any more');
  assert.deepEqual(events.map(e => e[0]), ['busy', 'busy', 'status']);
  backend.dispose();
});

test('load: the tutorial sandbox is neither remembered nor shown from memory', async () => {
  const root = project(1);
  const { app, host } = await makeApp(root);
  app.repos.saveCache();
  const key = [...host.state.keys()].find(k => k.startsWith('statusCache'));
  assert.ok(key, 'statuses of the real project are remembered');
  const before = JSON.stringify(host.state.get(key!));
  app.sandbox = true;
  await app.repos.refreshAll();
  app.repos.saveCache();
  assert.equal(JSON.stringify(host.state.get(key!)), before, 'nothing is written while the practice project is shown');
});
