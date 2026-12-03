import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { runAction } from '../src/core/actions';
import { explain } from '../src/core/app';
import { AutoFetch } from '../src/core/autofetch';
import { refMenu } from '../src/core/branches';
import { blameFile, lineNote } from '../src/core/git/blame';
import { GitError } from '../src/core/git/exec';
import { Hunk, fileHunks, hunkBlocks, parseHunks, toHeadLines, toggleHunk } from '../src/core/git/hunks';
import { LogFilter } from '../src/core/git/types';
import { LogSession } from '../src/core/views/log';
import { predictConflicts } from '../src/core/git/predict';
import { merge, rebase } from '../src/core/ops/branch';
import { commit } from '../src/core/ops/commit';
import { buildTodo } from '../src/core/ops/history';
import { TodoStep } from '../src/core/host';
import { push } from '../src/core/ops/sync';
import { allServers } from '../src/core/ops/web';
import { defaultFolder, listWorktrees, removeWorktree } from '../src/core/ops/worktree';
import { branchUrl, commitUrl, fileUrl, messageLinks, parseRemote, pullRequestUrl, signInServer, worthPullRequest } from '../src/core/weblinks';
import { commitFile, initRepo, makeApp, makeDir, sh, write } from './helpers';

const lines = (n: number, change: Record<number, string> = {}) =>
  Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

// ------------------------------------------------------------------ partial commit

/** Lines of the ticked blocks on one side of the diff, as 0-based [first, last]. */
const tickedLines = (hunks: Hunk[], side: 'working' | 'head', lineCount: number) => hunkBlocks(hunks, side, lineCount).filter(b => b.staged).map(b => [b.first, b.last]);

test('partial commit: parse a zero-context diff into blocks', () => {
  const diff = ['diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -2 +2 @@', '-old', '+new', '@@ -9,0 +10,2 @@ ctx', '+x', '+y', ''].join('\n');
  const p = parseHunks(diff);
  assert.equal(p.header.split('\n').length, 5);
  assert.deepEqual(p.hunks.map(h => [h.range, h.removed, h.added]), [
    ['-2,1 +2,1', ['old'], ['new']],
    ['-9,0 +10,2', [], ['x', 'y']],
  ]);
  assert.equal(p.hunks[1].body, '@@ -9,0 +10,2 @@ ctx\n+x\n+y\n');
  assert.deepEqual(parseHunks('').hunks, []);
});

test('partial commit: tick one block, commit it, the rest stays in the file', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', lines(20), 'base');
  write(dir, 'a.txt', lines(20, { 2: 'CHANGED TWO', 10: 'CHANGED TEN\nand one more', 19: 'CHANGED NINETEEN' }));
  const { app, repo } = await makeApp(dir);

  let hunks = await fileHunks(repo, 'a.txt');
  assert.deepEqual(hunks.map(h => [h.staged, h.line, h.removed, h.added]), [
    [false, 2, ['line 2'], ['CHANGED TWO']],
    [false, 10, ['line 10'], ['CHANGED TEN', 'and one more']],
    [false, 20, ['line 19'], ['CHANGED NINETEEN']],
  ]);

  // Tick the middle and the last block.
  assert.equal(await toggleHunk(repo, 'a.txt', hunks[1]), true);
  hunks = await fileHunks(repo, 'a.txt');
  assert.equal(await toggleHunk(repo, 'a.txt', hunks.find(h => h.line === 20)!), true);
  hunks = await fileHunks(repo, 'a.txt');
  assert.deepEqual(hunks.map(h => [h.staged, h.line]), [[false, 2], [true, 10], [true, 20]], 'ticked blocks keep their place in the working file');
  await app.repos.refreshNow(repo, false);
  assert.deepEqual(repo.status!.files.map(f => f.x + f.y), ['MM'], 'the file is partly ticked');

  // Untick the last one again.
  assert.equal(await toggleHunk(repo, 'a.txt', hunks[2]), true);
  hunks = await fileHunks(repo, 'a.txt');
  assert.deepEqual(hunks.map(h => [h.staged, h.line]), [[false, 2], [true, 10], [false, 20]]);

  // A block that no longer exists is refused instead of applying something else.
  assert.equal(await toggleHunk(repo, 'a.txt', { staged: false, range: '-5,1 +5,1' }), false);

  await app.repos.refreshNow(repo, false);
  assert.equal(await commit(app, { message: 'Only line ten', amend: false, push: false }), true);
  assert.equal(sh(dir, 'show', 'HEAD:a.txt'), lines(20, { 10: 'CHANGED TEN\nand one more' }).trimEnd());
  hunks = await fileHunks(repo, 'a.txt');
  assert.deepEqual(hunks.map(h => [h.staged, h.added[0]]), [[false, 'CHANGED TWO'], [false, 'CHANGED NINETEEN']], 'the other blocks are still uncommitted');
});

test('partial commit: added and deleted lines, CRLF files and a missing final newline', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'one\r\ntwo\r\nthree\r\nfour', 'base');
  write(dir, 'a.txt', 'zero\r\none\r\nthree\r\nfour\r\nfive');
  const { repo } = await makeApp(dir);
  const hunks = await fileHunks(repo, 'a.txt');
  assert.deepEqual(hunks.map(h => [h.line, h.removed, h.added]), [
    [1, [], ['zero']],
    [3, ['two'], []],
    [4, ['four'], ['four', 'five']],
  ]);
  // Positions shift after every tick, so the view reloads the blocks each time; so does the test.
  assert.equal(await toggleHunk(repo, 'a.txt', hunks[0]), true);
  assert.equal(await toggleHunk(repo, 'a.txt', (await fileHunks(repo, 'a.txt')).find(h => h.removed[0] === 'two')!), true);
  assert.equal(sh(dir, 'show', ':a.txt'), 'zero\r\none\r\nthree\r\nfour');
  assert.equal(await toggleHunk(repo, 'a.txt', (await fileHunks(repo, 'a.txt')).find(h => !h.staged)!), true);
  assert.equal(sh(dir, 'diff', '--stat'), '', 'everything is ticked now');
});

test('partial commit: ticked blocks are located on both sides of the diff', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', lines(20), 'base');
  write(dir, 'a.txt', lines(20, { 2: 'CHANGED TWO', 10: 'CHANGED TEN\nand one more', 19: 'CHANGED NINETEEN' }));
  const { repo } = await makeApp(dir);
  let hunks = await fileHunks(repo, 'a.txt');
  assert.deepEqual(tickedLines(hunks, 'working', 21), [], 'nothing is ticked yet');

  await toggleHunk(repo, 'a.txt', hunks[1]);
  hunks = await fileHunks(repo, 'a.txt');
  // Lines of the last commit: the unticked block after the ticked one is counted without its extra line.
  assert.deepEqual(hunks.map(h => [h.staged, h.line, h.origLine]), [[false, 2, 2], [true, 10, 10], [false, 20, 19]]);
  assert.deepEqual(tickedLines(hunks, 'working', 21), [[9, 10]], 'two added lines in the file being edited (0-based)');
  assert.deepEqual(tickedLines(hunks, 'head', 20), [[9, 9]], 'one removed line in the last commit');
  assert.deepEqual(tickedLines(hunks, 'working', 10), [[9, 9]], 'never past the end of the document');

  await toggleHunk(repo, 'a.txt', hunks[2]);
  hunks = await fileHunks(repo, 'a.txt');
  assert.deepEqual(tickedLines(hunks, 'working', 21), [[9, 10], [19, 19]]);
  assert.deepEqual(tickedLines(hunks, 'head', 20), [[9, 9], [18, 18]]);

  // A ticked deletion has lines only on the side of the last commit.
  write(dir, 'b.txt', 'one\ntwo\nthree\n');
  sh(dir, 'add', 'b.txt');
  sh(dir, 'commit', '-q', '-m', 'b');
  write(dir, 'b.txt', 'zero\none\nthree\n');
  hunks = await fileHunks(repo, 'b.txt');
  await toggleHunk(repo, 'b.txt', hunks.find(h => h.removed[0] === 'two')!);
  hunks = await fileHunks(repo, 'b.txt');
  assert.deepEqual(tickedLines(hunks, 'working', 3), []);
  assert.deepEqual(tickedLines(hunks, 'head', 3), [[1, 1]]);
  // Tick boxes in the diff: every block has one, ticked or not.
  assert.deepEqual(hunkBlocks(hunks, 'working', 3).map(b => [b.first, b.staged, b.own]), [[0, false, true]], 'the added line; the removal has no line in the working file');
  // One-column diff: the removed line is drawn above line 3 ("three"), so the box of the removal sits there.
  const anchored = hunkBlocks(hunks, 'working', 3, true);
  assert.deepEqual(anchored.map(b => [b.first, b.staged, b.own]), [[0, false, true], [2, true, false]]);
  // The box carries what toggleHunk needs: unticking the removal through it brings the block back to "not ticked".
  assert.equal(await toggleHunk(repo, 'b.txt', anchored[1]), true);
  assert.deepEqual((await fileHunks(repo, 'b.txt')).map(h => h.staged), [false, false]);
  assert.deepEqual(hunkBlocks([], 'working', 0, true), []);
});

// ------------------------------------------------------------------ servers: links, pull requests, Azure DevOps

const AZ = 'https://dev.azure.com/acme/Shop/_git/web';

test('servers: remote addresses of every shape, Azure DevOps included', () => {
  const base = (url: string, kinds?: Record<string, string>) => {
    const w = parseRemote(url, kinds);
    return w ? `${w.kind} ${w.base}` : undefined;
  };
  // GitHub and friends
  assert.equal(base('https://github.com/user/project.git'), 'github https://github.com/user/project');
  assert.equal(base('git@github.com:user/project.git'), 'github https://github.com/user/project');
  assert.equal(base('ssh://git@github.com:22/user/project'), 'github https://github.com/user/project');
  assert.equal(base('https://token@gitlab.com/group/sub/project.git'), 'gitlab https://gitlab.com/group/sub/project');
  assert.equal(base('git@bitbucket.org:team/project.git'), 'bitbucket https://bitbucket.org/team/project');
  assert.equal(base('https://codeberg.org/user/project'), 'gitea https://codeberg.org/user/project');
  // Azure DevOps: cloud, old addresses, SSH, on-premises server
  assert.equal(base(AZ), 'azure ' + AZ);
  assert.equal(base('https://acme@dev.azure.com/acme/Shop/_git/web'), 'azure ' + AZ);
  assert.equal(base('https://dev.azure.com/acme/My%20Shop/_git/Web%20Site'), 'azure https://dev.azure.com/acme/My%20Shop/_git/Web%20Site');
  assert.equal(base('https://dev.azure.com/acme/_git/web'), 'azure https://dev.azure.com/acme/_git/web');
  assert.equal(base('https://dev.azure.com/acme/Shop/_git/_optimized/web'), 'azure ' + AZ);
  assert.equal(base('git@ssh.dev.azure.com:v3/acme/Shop/web'), 'azure ' + AZ);
  assert.equal(base('acme@vs-ssh.visualstudio.com:v3/acme/Shop/web'), 'azure ' + AZ);
  assert.equal(base('ssh://acme@vs-ssh.visualstudio.com:22/DefaultCollection/Shop/_ssh/web'), 'azure ' + AZ);
  assert.equal(base('https://acme.visualstudio.com/DefaultCollection/Shop/_git/web'), 'azure https://acme.visualstudio.com/DefaultCollection/Shop/_git/web');
  assert.equal(base('http://tfs.corp.local:8080/tfs/Main/Shop/_git/web'), 'azure http://tfs.corp.local:8080/tfs/Main/Shop/_git/web');
  assert.equal(base('ssh://tfs.corp.local:22/tfs/Main/Shop/_git/web'), 'azure https://tfs.corp.local/tfs/Main/Shop/_git/web');
  assert.equal(base('https://dev.azure.com/acme'), undefined, 'not a repository address');
  // Self-hosted: the port of a web address is kept; the product comes from the setting
  assert.equal(base('https://git.corp.local:8443/team/app.git'), 'github https://git.corp.local:8443/team/app');
  assert.equal(base('git@git.corp.local:team/app.git', { 'git.corp.local': 'gitlab' }), 'gitlab https://git.corp.local/team/app');
  // Not servers
  for (const local of ['C:/work/repo.git', 'C:\\work\\repo', '/srv/git/repo.git', '../repo', 'file:///srv/repo.git']) assert.equal(base(local), undefined, local);
});

test('servers: pages of a commit, a branch, lines of a file and a new pull request', () => {
  const gh = parseRemote('git@github.com:user/project.git')!;
  const gl = parseRemote('https://gitlab.com/group/project.git')!;
  const bb = parseRemote('git@bitbucket.org:team/project.git')!;
  const az = parseRemote('git@ssh.dev.azure.com:v3/acme/Shop/web')!;
  assert.equal(commitUrl(gh, 'abc123'), 'https://github.com/user/project/commit/abc123');
  assert.equal(commitUrl(gl, 'abc123'), 'https://gitlab.com/group/project/-/commit/abc123');
  assert.equal(commitUrl(bb, 'abc123'), 'https://bitbucket.org/team/project/commits/abc123');
  assert.equal(commitUrl(az, 'abc123'), AZ + '/commit/abc123');
  assert.equal(branchUrl(gh, 'feature/log in'), 'https://github.com/user/project/tree/feature/log%20in');
  assert.equal(branchUrl(az, 'feature/login'), AZ + '?version=GBfeature%2Flogin');
  assert.equal(fileUrl(gh, 'abc', 'src/a b.ts', [3, 7]), 'https://github.com/user/project/blob/abc/src/a%20b.ts#L3-L7');
  assert.equal(fileUrl(gh, 'abc', 'a.ts', [3, 3]), 'https://github.com/user/project/blob/abc/a.ts#L3');
  assert.equal(fileUrl(gl, 'abc', 'a.ts', [3, 7]), 'https://gitlab.com/group/project/-/blob/abc/a.ts#L3-7');
  assert.equal(fileUrl(bb, 'abc', 'a.ts', [3, 7]), 'https://bitbucket.org/team/project/src/abc/a.ts#lines-3:7');
  assert.equal(fileUrl(az, 'abc', 'src/a.ts', [3, 7]), AZ + '?path=%2Fsrc%2Fa.ts&version=GCabc&line=3&lineEnd=8&lineStartColumn=1&lineEndColumn=1&lineStyle=plain&_a=contents');
  assert.equal(fileUrl(az, 'abc', 'src/a.ts'), AZ + '?path=%2Fsrc%2Fa.ts&version=GCabc&_a=contents');
  assert.equal(pullRequestUrl(gh, 'feature/x'), 'https://github.com/user/project/pull/new/feature/x');
  assert.equal(pullRequestUrl(gl, 'feature/x'), 'https://gitlab.com/group/project/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature%2Fx');
  assert.equal(pullRequestUrl(bb, 'feature/x'), 'https://bitbucket.org/team/project/pull-requests/new?source=feature%2Fx');
  assert.equal(pullRequestUrl(az, 'feature/x'), AZ + '/pullrequestcreate?sourceRef=feature%2Fx');
  assert.equal(worthPullRequest('main'), false);
  assert.equal(worthPullRequest('release/1.2'), false);
  assert.equal(worthPullRequest('feature/x'), true);
});

test('servers: numbers in commit messages lead to work items, issues and pull requests', () => {
  const find = (url: string, text: string) => messageLinks(parseRemote(url)!, text).map(l => [text.slice(l.start, l.end), l.url]);
  assert.deepEqual(find(AZ, 'Merged PR 42: Fix login #1234, see a#5 and http://x/#7'), [
    ['PR 42', AZ + '/pullrequest/42'],
    ['#1234', 'https://dev.azure.com/acme/Shop/_workitems/edit/1234'],
  ]);
  assert.deepEqual(find('git@github.com:u/p.git', 'Fix crash (#12)'), [['#12', 'https://github.com/u/p/issues/12']]);
  assert.deepEqual(find('https://gitlab.com/g/p', 'Closes #3, see !8'), [
    ['#3', 'https://gitlab.com/g/p/-/issues/3'],
    ['!8', 'https://gitlab.com/g/p/-/merge_requests/8'],
  ]);
  assert.deepEqual(find('git@bitbucket.org:t/p.git', 'Merged in x (pull request #9) #5'), [['pull request #9', 'https://bitbucket.org/t/p/pull-requests/9']]);
  assert.deepEqual(find(AZ, 'No numbers here'), []);
});

test('servers: sign-in questions are recognized per server', () => {
  assert.deepEqual(signInServer("Password for 'https://acme@dev.azure.com': "), { kind: 'azure', host: 'dev.azure.com', secret: true });
  assert.deepEqual(signInServer("Username for 'https://acme.visualstudio.com': "), { kind: 'azure', host: 'acme.visualstudio.com', secret: false });
  assert.deepEqual(signInServer("Password for 'https://user@github.com': "), { kind: 'github', host: 'github.com', secret: true });
  assert.deepEqual(signInServer("Password for 'https://git.corp.local': ", { 'git.corp.local': 'gitlab' }), { kind: 'gitlab', host: 'git.corp.local', secret: true });
  assert.equal(signInServer("Enter passphrase for key '/home/me/.ssh/id_rsa': "), undefined);
});

/**
 * A repository whose "origin" has a web address, while git really talks to a local bare repository
 * (url.<local>.insteadOf): everything works as with a real server, without a network.
 */
function withServer(dir: string, address: string, branch = 'main'): string {
  const remote = makeDir('server');
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  sh(dir, 'config', `url.${remote.replace(/\\/g, '/')}.insteadOf`, address);
  sh(dir, 'remote', 'add', 'origin', address);
  sh(dir, 'push', '-q', '-u', 'origin', branch);
  return remote;
}

test('servers: one workspace, root in Azure DevOps and a nested repository on GitHub', async () => {
  const root = initRepo('mixed');
  write(root, '.gitignore', 'libs/\n');
  const first = commitFile(root, 'a.txt', 'one\ntwo\nthree\n', 'Root commit #77');
  withServer(root, AZ);
  const nested = path.join(root, 'libs', 'ui');
  mkdirSync(nested, { recursive: true });
  sh(nested, 'init', '-q', '-b', 'main');
  const lib = commitFile(nested, 'b.txt', 'b\n', 'Lib commit');
  withServer(nested, 'git@github.com:acme/ui.git');
  const { app, host } = await makeApp(root);
  const [r, n] = [app.repos.repos.find(x => x.root.endsWith('mixed-' + root.split('-').pop()))!, app.repos.repos.find(x => x.name === 'ui')!];
  assert.ok(r && n, 'both repositories are found');

  const servers = await allServers(app);
  assert.deepEqual([servers[r.id].name, servers[n.id].name], ['Azure DevOps', 'GitHub']);

  // Commits open on the server of their own repository.
  await runAction(app, 'openOnServer', { repo: r.id, hashes: [first] });
  await runAction(app, 'openOnServer', { repo: n.id, hashes: [lib] });
  await runAction(app, 'copyServerLink', { repo: n.id, hashes: [lib] });
  assert.deepEqual(host.opened, [`${AZ}/commit/${first}`, `https://github.com/acme/ui/commit/${lib}`]);
  assert.deepEqual(host.copied, [`https://github.com/acme/ui/commit/${lib}`]);

  // A file with lines; the branch; the branch menu names the right product.
  host.opened = [];
  await runAction(app, 'openOnServer', { repo: r.id, path: path.join(root, 'a.txt'), lines: [2, 3] });
  await runAction(app, 'openOnServer', { repo: n.id, ref: 'main' });
  assert.deepEqual(host.opened, [`${AZ}?path=%2Fa.txt&version=GC${first}&line=2&lineEnd=4&lineStartColumn=1&lineEndColumn=1&lineStyle=plain&_a=contents`, 'https://github.com/acme/ui/tree/main']);
  assert.ok(refMenu(r, r.findRef('main')!, servers[r.id]).some(e => e.label === 'Open on Azure DevOps'));
  assert.ok(refMenu(n, n.findRef('main')!, servers[n.id]).some(e => e.label === 'Create Pull Request…'));

  // A commit that is not pushed has no page yet: explained instead of opening a dead link.
  host.opened = [];
  const local = commitFile(root, 'a.txt', 'one\ntwo\nthree\nfour\n', 'Local only');
  await app.repos.refreshNow(r, true);
  await runAction(app, 'openOnServer', { repo: r.id, hashes: [local] });
  assert.deepEqual(host.opened, []);
  assert.match(host.last(), /only on your computer/);
  // …but a link to a file still works: it points at the newest commit the server has.
  await runAction(app, 'copyServerLink', { repo: r.id, path: path.join(root, 'a.txt'), lines: [1, 1] });
  assert.match(host.copied[host.copied.length - 1], new RegExp(`version=GC${first}&line=1&lineEnd=2`));
});

test('servers: pushing a feature branch offers a pull request on the right server', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  withServer(dir, AZ);
  sh(dir, 'checkout', '-q', '-b', 'feature/login');
  commitFile(dir, 'a.txt', 'a\nb\n', 'Login');
  const { app, host, repo } = await makeApp(dir);
  await push(app, [repo]);
  const note = host.notes[host.notes.length - 1];
  assert.match(note.text, /Pushed 1 commit/);
  assert.deepEqual(note.actions.map(a => a.label), ['Create Pull Request']);
  await note.actions[0].run();
  assert.deepEqual(host.opened, [AZ + '/pullrequestcreate?sourceRef=feature%2Flogin']);

  // Pushing main offers nothing.
  sh(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'c.txt', 'c\n', 'On main');
  await app.repos.refreshNow(repo, true);
  await push(app, [repo]);
  assert.deepEqual(host.notes[host.notes.length - 1].actions, []);
});

test('servers: a protected branch (Azure DevOps policy) — commits move to a new branch and a pull request opens', async () => {
  const dir = initRepo();
  const base = commitFile(dir, 'a.txt', 'a\n', 'base');
  const remote = withServer(dir, AZ);
  // The server refuses direct pushes to main, exactly as Azure DevOps words it.
  write(remote, 'hooks/pre-receive', '#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = "refs/heads/main" ]; then\n    echo "TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch." >&2\n    exit 1\n  fi\ndone\nexit 0\n');
  chmodSync(path.join(remote, 'hooks/pre-receive'), 0o755);
  const c1 = commitFile(dir, 'a.txt', 'a\nb\n', 'First change');
  const c2 = commitFile(dir, 'a.txt', 'a\nb\nc\n', 'Second change');
  write(dir, 'wip.txt', 'not committed yet\n');
  const { app, host, repo } = await makeApp(dir);

  await push(app, [repo]);
  const note = host.notes[host.notes.length - 1];
  assert.equal(note.kind, 'warn');
  assert.match(note.text, /protected/);
  assert.equal(note.actions[0].label, 'Move Commits to a New Branch…');

  host.answers.moveToNewBranch = { name: 'feature/changes', push: true };
  await note.actions[0].run();
  assert.deepEqual(host.errors().slice(1), [], 'no further problems');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/changes');
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), c2);
  assert.equal(sh(dir, 'rev-parse', 'main'), base, 'main is back in step with the server');
  assert.equal(sh(dir, 'log', '--format=%H', 'main..feature/changes').split('\n').length, 2);
  assert.equal(sh(remote, 'rev-parse', 'refs/heads/feature/changes'), c2, 'the new branch is on the server');
  assert.ok(c1);
  assert.equal(sh(dir, 'status', '--porcelain'), '?? wip.txt', 'uncommitted work came along');
  assert.deepEqual(host.opened, [AZ + '/pullrequestcreate?sourceRef=feature%2Fchanges']);
});

test('servers: explanations of server refusals', () => {
  const err = (text: string) => explain(new GitError(['push'], 1, '', text)).kind;
  assert.equal(err('remote: error: GH006: Protected branch update failed for refs/heads/main.\n ! [remote rejected] main -> main (protected branch hook declined)'), 'protected');
  assert.equal(err('remote: GitLab: You are not allowed to push code to protected branches on this project.'), 'protected');
  assert.equal(err(' ! [remote rejected] main -> main (TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.)'), 'protected');
  assert.equal(err('remote: TF401019: The Git repository with name or identifier web does not exist or you do not have permissions for the operation you are attempting.'), 'auth');
  assert.equal(err("remote: TF401027: You need the Git 'GenericContribute' permission to perform this action."), 'auth');
  assert.equal(err(' ! [rejected]        main -> main (fetch first)'), 'rejected');
});

// ------------------------------------------------------------------ background fetch

test('background fetch: quietly learns about new commits, respects the setting, focus and the interval', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'a\n', 'base');
  const remote = makeDir('server');
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  sh(dir, 'remote', 'add', 'origin', remote);
  sh(dir, 'push', '-q', '-u', 'origin', 'main');
  const mate = makeDir('mate');
  sh(mate, 'clone', '-q', remote, '.');
  commitFile(mate, 'b.txt', 'b\n', 'From a colleague');
  sh(mate, 'push', '-q');
  // A second repository without a server and one whose server is unreachable must not disturb anything.
  const lonely = path.join(dir, 'lonely');
  mkdirSync(lonely);
  sh(lonely, 'init', '-q', '-b', 'main');
  commitFile(lonely, 'x.txt', 'x\n', 'x');
  const offline = path.join(dir, 'offline');
  mkdirSync(offline);
  sh(offline, 'init', '-q', '-b', 'main');
  commitFile(offline, 'y.txt', 'y\n', 'y');
  sh(offline, 'remote', 'add', 'origin', path.join(dir, 'no-such-server.git'));

  const { app, host } = await makeApp(dir);
  const repo = app.repos.repos.find(r => r.root === app.repos.forPath(path.join(dir, 'a.txt'))!.root)!;
  let minutes = 10;
  let focused = true;
  let now = 1_000_000;
  const auto = new AutoFetch(app, { minutes: () => minutes, focused: () => focused, now: () => now });

  assert.equal(await auto.tick(), 0, 'too early');
  now += 11 * 60_000;
  focused = false;
  assert.equal(await auto.tick(), 0, 'the window is not in use');
  focused = true;
  minutes = 0;
  assert.equal(await auto.tick(), 0, 'switched off');
  minutes = 10;
  assert.equal(repo.status!.behind, 0);
  assert.equal(await auto.tick(), 1, 'only the repository with a reachable server is fetched');
  assert.equal(repo.status!.behind, 1, 'the counter knows about the new commit');
  assert.equal(sh(dir, 'status', '--porcelain', '--untracked-files=no'), '', 'files are untouched');
  assert.deepEqual(host.notes, [], 'nothing is shown, not even for the unreachable server');
  assert.equal(await auto.tick(), 0, 'not again until the interval passes');
});

// ------------------------------------------------------------------ blame of the current line

test('current line blame: committed, unsaved and other people\'s lines', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'one\ntwo\nthree\n', 'Add the list');
  sh(dir, '-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', 'commit', '-q', '--allow-empty', '-m', 'noop');
  write(dir, 'a.txt', 'one\nTWO\nthree\n');
  sh(dir, '-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', 'commit', '-qam', 'Shout the second line');
  const { repo } = await makeApp(dir);
  const me = { name: 'Test User', email: 'test@example.com' };
  const now = Date.now();

  const whole = (await blameFile(repo, 'a.txt'))!;
  assert.deepEqual(whole.map(c => [c.author, c.summary]), [['Test User', 'Add the list'], ['Ann', 'Shout the second line'], ['Test User', 'Add the list']]);
  assert.match(lineNote(whole[0], me, now), /^You, .+ • Add the list$/);
  assert.match(lineNote(whole[1], me, now), /^Ann, .+ • Shout the second line$/);

  // The text in the editor is not saved yet: lines are matched against it, one line at a time.
  const unsaved = 'zero\none\nTWO\nthree\n';
  const first = (await blameFile(repo, 'a.txt', unsaved, 1))!;
  assert.equal(first.length, 1);
  assert.equal(lineNote(first[0], me), 'You • not committed yet');
  assert.equal((await blameFile(repo, 'a.txt', unsaved, 3))![0].author, 'Ann', 'the shifted line keeps its author');

  assert.equal(await blameFile(repo, 'never-committed.txt'), undefined);
});

// ------------------------------------------------------------------ conflict prediction

test('conflict prediction: says before the merge or rebase whether it will collide, and where', async () => {
  const dir = initRepo();
  commitFile(dir, 'a.txt', 'one\ntwo\nthree\n', 'base');
  commitFile(dir, 'b.txt', 'b\n', 'b');
  sh(dir, 'checkout', '-q', '-b', 'clash');
  commitFile(dir, 'a.txt', 'one\nTWO from clash\nthree\n', 'clash edits a');
  sh(dir, 'checkout', '-q', '-b', 'calm', 'main');
  commitFile(dir, 'c.txt', 'c\n', 'calm adds c');
  sh(dir, 'checkout', '-q', 'main');
  commitFile(dir, 'a.txt', 'one\nTWO from main\nthree\n', 'main edits a');
  const { app, host, repo } = await makeApp(dir);
  const before = sh(dir, 'status', '--porcelain') + sh(dir, 'rev-parse', 'HEAD');

  assert.deepEqual(await predictConflicts(repo, 'HEAD', 'clash'), ['a.txt']);
  assert.deepEqual(await predictConflicts(repo, 'HEAD', 'calm'), []);
  assert.equal(await predictConflicts(repo, 'HEAD', 'no-such-branch'), undefined);
  assert.equal(sh(dir, 'status', '--porcelain') + sh(dir, 'rev-parse', 'HEAD'), before, 'the check changes nothing');

  // The previews show the prediction.
  host.answers.merge = false;
  await merge(app, repo, 'clash');
  let facts = host.dialogs[host.dialogs.length - 1].facts!;
  assert.ok(facts.some(f => f.kind === 'warn' && /conflict is expected in 1 file/.test(f.text) && f.items?.[0] === 'a.txt'), JSON.stringify(facts));
  await merge(app, repo, 'calm');
  facts = host.dialogs[host.dialogs.length - 1].facts!;
  assert.ok(facts.some(f => f.kind === 'ok' && /without conflicts/.test(f.text)));
  host.answers.rebase = false;
  await rebase(app, repo, 'clash');
  facts = host.dialogs[host.dialogs.length - 1].facts!;
  assert.ok(facts.some(f => f.kind === 'warn' && f.items?.includes('a.txt')));
});

// ------------------------------------------------------------------ a file from another commit or branch

test('file from another commit or branch: get a version, compare, take back one file of a commit', async () => {
  const dir = initRepo();
  const v1 = commitFile(dir, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n', 'v1');
  write(dir, 'a.txt', 'one\nTWO\nthree\nfour\nfive\nsix\n');
  write(dir, 'b.txt', 'b\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-qm', 'v2 touches a and b');
  const v2 = sh(dir, 'rev-parse', 'HEAD');
  commitFile(dir, 'a.txt', 'one\nTWO\nthree\nfour\nfive\nSIX\n', 'v3');
  sh(dir, 'checkout', '-q', '-b', 'other', v1);
  commitFile(dir, 'a.txt', 'from the other branch\n', 'other');
  sh(dir, 'checkout', '-q', 'main');
  const { app, host, repo } = await makeApp(dir);
  const head = sh(dir, 'rev-parse', 'HEAD');

  // Take back what v2 did to a.txt only: b.txt stays, the later change of line six stays.
  await runAction(app, 'revertFileChanges', { repo: repo.id, hashes: [v2], files: [{ path: 'a.txt', x: '.', y: '.', kind: 'tracked' }] });
  assert.equal(sh(dir, 'show', ':a.txt'), 'one\nTWO\nthree\nfour\nfive\nSIX', 'the index is untouched');
  assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\nfour\nfive\nSIX\n');
  assert.equal(sh(dir, 'status', '--porcelain'), 'M a.txt', 'an ordinary uncommitted change');
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), head, 'no commit was made');

  // Get the version from the first commit: the file had uncommitted edits, so the preview warns in red.
  await runAction(app, 'fileFromRevision', { repo: repo.id, hashes: [v1], files: [{ path: 'a.txt', x: '.', y: 'M', kind: 'tracked' }] });
  const spec = host.dialogs[host.dialogs.length - 1];
  assert.equal(spec.danger, 2);
  assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\nfour\nfive\nsix\n');

  // From a branch chosen in a list.
  sh(dir, 'checkout', '-q', '--', 'a.txt');
  await app.repos.refreshNow(repo, true);
  host.picks.push(items => items.find(i => i.label === 'other')!.value);
  await runAction(app, 'fileFromRevision', { repo: repo.id, path: path.join(dir, 'a.txt') });
  assert.equal(host.dialogs[host.dialogs.length - 1].danger, 0);
  assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'from the other branch\n');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'the branch did not change');

  // Compare: a diff against the chosen revision; identical files are reported instead.
  host.diffs = [];
  await runAction(app, 'compareFileWith', { repo: repo.id, ref: 'main', path: path.join(dir, 'a.txt') });
  assert.deepEqual(host.diffs.map(d => [d.left, d.right]), [[{ ref: 'main' }, 'working']]);
  await runAction(app, 'compareFileWith', { repo: repo.id, ref: 'other', path: path.join(dir, 'a.txt') });
  assert.match(host.last(), /identical/);

  // A file that does not exist there; lines that changed again later.
  await runAction(app, 'fileFromRevision', { repo: repo.id, hashes: [v1], files: [{ path: 'b.txt', x: '.', y: '.', kind: 'tracked' }] });
  assert.match(host.last(), /does not exist in/);
  await runAction(app, 'revertFileChanges', { repo: repo.id, hashes: [v2], files: [{ path: 'a.txt', x: '.', y: '.', kind: 'tracked' }] });
  assert.match(host.last(), /cannot be taken back automatically/);
});

// ------------------------------------------------------------------ history of lines, search in changed code

test('history of selected lines and search of commits by changed code', async () => {
  const dir = initRepo();
  const text = (over: Record<number, string> = {}) => lines(12, over);
  const c1 = commitFile(dir, 'a.txt', text(), 'create');
  const c2 = commitFile(dir, 'a.txt', text({ 3: 'const limit = 10;' }), 'add the limit');
  const c3 = commitFile(dir, 'a.txt', text({ 3: 'const limit = 10;', 9: 'nine!' }), 'touch line nine');
  commitFile(dir, 'other.txt', 'limit is mentioned in a message only\n', 'talk about the limit');
  const c5 = commitFile(dir, 'a.txt', text({ 3: 'const maximum = 10;', 9: 'nine!' }), 'rename it');
  const { app, repo } = await makeApp(dir);
  const all = async (filter: LogFilter) => (await (await LogSession.create(app, filter)).next(50)).rows.map(r => r[6]);

  // Lines: only the commits that changed line 3 — not the one that touched line 9.
  assert.deepEqual(await all({ path: path.join(dir, 'a.txt'), lines: [3, 3] }), ['rename it', 'add the limit', 'create']);
  assert.deepEqual(await all({ path: path.join(dir, 'a.txt'), lines: [9, 9] }), ['touch line nine', 'create']);
  assert.deepEqual(await all({ path: path.join(dir, 'a.txt'), lines: [500, 600] }), [], 'lines beyond the end of the file');

  // Code: commits where the text appeared or disappeared, wherever the message says nothing about it.
  assert.deepEqual(await all({ code: 'const limit' }), ['rename it', 'add the limit']);
  assert.deepEqual(await all({ text: 'limit' }), ['talk about the limit', 'add the limit'], 'the usual search looks at messages');
  assert.ok(c1 && c2 && c3 && c5);

  // The selection is made in the edited file: two new lines at the top shift everything by two.
  write(dir, 'a.txt', 'new 1\nnew 2\n' + text({ 3: 'const maximum = 10;', 9: 'nine!' }));
  assert.deepEqual(await toHeadLines(repo, 'a.txt', [5, 5]), [3, 3]);
  assert.deepEqual(await toHeadLines(repo, 'a.txt', [1, 5]), [1, 3], 'new lines at the edge are skipped');
  assert.equal(await toHeadLines(repo, 'a.txt', [1, 2]), undefined, 'only new lines: no history');
  write(dir, 'a.txt', text({ 3: 'const maximum = 10;', 9: 'nine!' }).replace('line 5\nline 6\n', 'FIVE-SIX\n'));
  assert.deepEqual(await toHeadLines(repo, 'a.txt', [5, 5]), [5, 6], 'an edited line maps to what it replaced');
  assert.deepEqual(await toHeadLines(repo, 'a.txt', [8, 8]), [9, 9]);
});

// ------------------------------------------------------------------ interactive rebase

test('interactive rebase: reorder, squash, fixup, reword and drop in one go', async () => {
  const dir = initRepo();
  commitFile(dir, 'base.txt', 'base\n', 'base');
  const hashes: Record<string, string> = {};
  for (const [file, msg] of [['a.txt', 'Add a'], ['b.txt', 'Add b'], ['a2.txt', 'fix a\n\nmore words about a'], ['junk.txt', 'debug junk'], ['c.txt', 'Add c'], ['b2.txt', 'typo in b']]) {
    hashes[msg.split('\n')[0]] = commitFile(dir, file, file + '\n', msg);
  }
  write(dir, 'wip.txt', 'uncommitted\n');
  const { app, host, repo } = await makeApp(dir);

  // The list arrives newest first.
  host.todo = items => {
    assert.deepEqual(items.map(i => i.label), ['typo in b', 'Add c', 'debug junk', 'fix a', 'Add b', 'Add a']);
    assert.equal(items[3].message, 'fix a\n\nmore words about a');
    const step = (label: string, action: TodoStep['action'], message?: string): TodoStep => ({ id: items.find(i => i.label === label)!.id, action, message });
    // Newest on top: c (reworded) / b with its typo fix folded in / a with "fix a" squashed (messages joined) / junk removed.
    return [step('Add c', 'reword', 'Add c, the third letter'), step('typo in b', 'fixup'), step('Add b', 'pick'), step('fix a', 'squash'), step('Add a', 'pick'), step('debug junk', 'drop')];
  };
  await runAction(app, 'interactiveRebase', { repo: repo.id, hashes: [hashes['Add a']] });
  assert.deepEqual(host.errors(), []);
  assert.equal(sh(dir, 'log', '--format=%s', 'HEAD~3..HEAD'), 'Add c, the third letter\nAdd b\nAdd a');
  assert.equal(sh(dir, 'log', '-1', '--format=%B', 'HEAD~2'), 'Add a\n\nfix a\n\nmore words about a');
  assert.equal(sh(dir, 'show', '--format=', '--name-only', 'HEAD~2'), 'a.txt\na2.txt');
  assert.equal(sh(dir, 'show', '--format=', '--name-only', 'HEAD~1'), 'b.txt\nb2.txt');
  assert.equal(sh(dir, 'log', '-1', '--format=%s', 'HEAD~3'), 'base');
  assert.equal(sh(dir, 'ls-files', 'junk.txt'), '', 'the dropped commit is gone');
  assert.equal(sh(dir, 'status', '--porcelain'), '?? wip.txt', 'uncommitted work is back, no operation is left unfinished');
  assert.match(host.last(), /Commits reworked/);

  // Undo returns the branch to where it was.
  await host.notes[host.notes.length - 1].actions.find(a => a.label === 'Undo')!.run();
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), hashes['typo in b']);

  // Nothing changed → nothing happens. A list that cannot work is refused before git is touched.
  host.todo = undefined;
  await runAction(app, 'interactiveRebase', { repo: repo.id, hashes: [hashes['Add c']] });
  assert.match(host.last(), /Nothing was changed/);
  host.todo = items => items.map((i, n) => ({ id: i.id, action: n === items.length - 1 ? 'squash' : 'pick' }));
  await runAction(app, 'interactiveRebase', { repo: repo.id, hashes: [hashes['Add c']] });
  assert.match(host.last(), /nothing older to be squashed into/);
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), hashes['typo in b']);
});

test('interactive rebase: the todo list is built from the edited steps', () => {
  const original = new Map([['a', 'A'], ['b', 'B\n\nbody'], ['c', 'C']]);
  const built = buildTodo([{ id: 'a', action: 'reword', message: 'A!' }, { id: 'b', action: 'squash' }, { id: 'c', action: 'pick' }], original, i => `C:\\tmp\\m${i}.txt`);
  assert.ok(typeof built !== 'string');
  assert.equal(built.todo, 'pick a\nfixup b\nexec git commit --amend --no-verify -q -F "C:/tmp/m0.txt"\npick c\n');
  assert.deepEqual(built.files, [{ path: 'C:\\tmp\\m0.txt', text: 'A!\n\nB\n\nbody\n' }]);
  assert.equal(typeof buildTodo([{ id: 'a', action: 'drop' }], original, () => 'x'), 'string');
});

// ------------------------------------------------------------------ update of a branch that is not checked out

test('update a branch you are not on: moves forward, files untouched, undo; own commits, diverged, open elsewhere, deleted on server', async () => {
  const remote = makeDir('remote');
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  const mine = initRepo('mine');
  const base = commitFile(mine, 'a.txt', 'a\n', 'base');
  sh(mine, 'remote', 'add', 'origin', remote);
  sh(mine, 'push', '-q', '-u', 'origin', 'main');
  sh(mine, 'checkout', '-q', '-b', 'feature');
  commitFile(mine, 'f.txt', 'f\n', 'feature work');
  write(mine, 'a.txt', 'not committed\n');
  const mate = makeDir('mate');
  sh(mate, 'clone', '-q', remote, '.');
  commitFile(mate, 'm1.txt', 'm\n', 'mate 1');
  const m2 = commitFile(mate, 'm2.txt', 'm\n', 'mate 2');
  sh(mate, 'push', '-q');
  const { app, host, repo } = await makeApp(mine);
  const updateMain = () => runAction(app, 'updateBranch', { repo: repo.id, ref: 'main' });
  const button = (label: string) => host.notes[host.notes.length - 1].actions.find(a => a.label === label)!;

  // Offered for a branch that follows the server; the current branch keeps its own Update; a branch without a server has none.
  assert.ok(refMenu(repo, repo.findRef('main')!).some(e => e.id === 'updateBranch'));
  assert.deepEqual(refMenu(repo, repo.findRef('feature')!).filter(e => /^update/.test(e.id)).map(e => e.id), ['update']);
  sh(mine, 'branch', 'local-only');
  await app.repos.refreshNow(repo, true);
  assert.ok(!refMenu(repo, repo.findRef('local-only')!).some(e => e.id === 'updateBranch'));

  // The branch moves to the server's commits; the current branch and the uncommitted edit stay.
  await updateMain();
  assert.deepEqual(host.errors(), []);
  assert.equal(host.dialogs[0].op, 'updateBranch');
  assert.equal(host.dialogs[0].command, 'git fetch origin main\ngit fetch . origin/main:main');
  assert.equal(sh(mine, 'rev-parse', 'main'), m2);
  assert.equal(repo.findRef('main')!.hash, m2, 'the Log sees the branch in its new place');
  assert.equal(repo.status!.head, 'feature');
  assert.equal(readFileSync(path.join(mine, 'a.txt'), 'utf8'), 'not committed\n');
  assert.match(host.last(), /main is updated: 2 new commits received\. You are still on feature\./);

  // Undo puts the branch back; a second update brings the commits again; a third has nothing to do.
  await button('Undo').run();
  assert.equal(sh(mine, 'rev-parse', 'main'), base);
  await updateMain();
  assert.equal(sh(mine, 'rev-parse', 'main'), m2);
  await updateMain();
  assert.match(host.last(), /main is up to date/);

  // Commits of its own that are not pushed: nothing to receive, and they are mentioned.
  const own = sh(mine, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'own');
  sh(mine, 'update-ref', 'refs/heads/main', own);
  await app.repos.refreshNow(repo, true);
  await updateMain();
  assert.match(host.last(), /already has everything from the server\. It has 1 commit of its own/);

  // Both sides have new commits: joining them needs a checkout, which is offered and never done silently.
  commitFile(mate, 'm3.txt', 'm\n', 'mate 3');
  sh(mate, 'push', '-q');
  await updateMain();
  assert.match(host.last(), /cannot be updated from here: it has commits of its own \(1\) and the server has new ones \(1\)/);
  assert.equal(sh(mine, 'rev-parse', 'main'), own);
  assert.ok(button('Checkout and Update'));

  // Open in another folder of the repository: git would not let it move, and the user is sent there.
  sh(mine, 'branch', '--track', 'release', 'origin/main');
  sh(mine, 'update-ref', 'refs/heads/release', base);
  const folder = path.join(path.dirname(mine), path.basename(mine) + '-release');
  sh(mine, 'worktree', 'add', '-q', folder, 'release');
  await app.repos.refreshNow(repo, true);
  await runAction(app, 'updateBranch', { repo: repo.id, ref: 'release' });
  assert.match(host.last(), /release is open in another folder of this repository/);
  assert.equal(sh(mine, 'rev-parse', 'release'), base);

  // The server branch was deleted (merged and removed): said plainly instead of git's error.
  sh(mine, 'branch', 'done-work', base);
  sh(mine, 'push', '-q', '-u', 'origin', 'done-work');
  sh(mate, 'push', '-q', 'origin', '--delete', 'done-work');
  await app.repos.refreshNow(repo, true);
  const errorsBefore = host.errors().length;
  await runAction(app, 'updateBranch', { repo: repo.id, ref: 'done-work' });
  assert.match(host.last(), /done-work no longer exists on the server/);
  assert.equal(host.notes.filter(n => n.kind === 'error').length, 0);
  assert.equal(host.errors().length, errorsBefore + 1);
});

// ------------------------------------------------------------------ worktrees

test('worktrees: a second folder for another branch, listed, protected from double checkout, removed', async () => {
  const dir = initRepo('wt');
  commitFile(dir, 'a.txt', 'a\n', 'base');
  sh(dir, 'branch', 'feature/login');
  const { app, host, repo } = await makeApp(dir);

  // Existing branch → the suggested folder next to the repository.
  const folder = defaultFolder(repo, 'feature/login');
  assert.equal(path.basename(folder), path.basename(dir) + '-feature-login');
  host.answers.worktree = { open: true };
  await runAction(app, 'addWorktree', { repo: repo.id, ref: 'feature/login' });
  assert.deepEqual(host.errors(), []);
  assert.equal(sh(folder, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/login');
  assert.deepEqual(host.folders.map(f => path.basename(f)), [path.basename(folder)], 'the new folder opens in a new window');
  let list = await listWorktrees(repo);
  assert.deepEqual(list.map(w => [w.branch, w.main]), [['main', true], ['feature/login', false]]);

  // The same branch cannot be opened twice: explained before git is asked, and when git refuses a checkout.
  await runAction(app, 'addWorktree', { repo: repo.id, ref: 'feature/login' });
  assert.match(host.last(), /already open in the folder/);
  await runAction(app, 'checkout', { repo: repo.id, ref: 'feature/login' });
  assert.match(host.errors().pop()!, /already open in another folder/);

  // A new branch in its own folder, chosen from the list.
  host.picks.push(items => items.find(i => i.label === 'Add a worktree…')!.value, items => items[0].value);
  host.answers.worktree = { name: 'hotfix', folder: path.join(path.dirname(dir), 'hotfix-folder'), open: false };
  await runAction(app, 'worktrees', { repo: repo.id });
  assert.equal(sh(path.join(path.dirname(dir), 'hotfix-folder'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'hotfix');

  // Removing a folder with uncommitted work warns in red; the branch survives.
  write(folder, 'a.txt', 'changed in the worktree\n');
  list = await listWorktrees(repo);
  await removeWorktree(app, repo, list.find(w => w.branch === 'feature/login')!);
  const spec = host.dialogs[host.dialogs.length - 1];
  assert.equal(spec.danger, 2);
  assert.match(spec.facts![0].text, /1 uncommitted change/);
  assert.equal(existsSync(folder), false);
  assert.ok(sh(dir, 'rev-parse', '--verify', 'feature/login'));
  assert.deepEqual((await listWorktrees(repo)).map(w => w.branch), ['main', 'hotfix']);

  // A locked folder without changes of its own: git wants to be told twice, and is.
  const hotfix = path.join(path.dirname(dir), 'hotfix-folder');
  sh(dir, 'worktree', 'lock', hotfix);
  const locked = (await listWorktrees(repo)).find(w => w.branch === 'hotfix')!;
  assert.equal(locked.locked, true);
  const errorsBefore = host.errors().length;
  await removeWorktree(app, repo, locked);
  assert.deepEqual(host.errors().slice(errorsBefore), []);
  assert.match(host.dialogs[host.dialogs.length - 1].command!, /remove --force --force /);
  assert.equal(existsSync(hotfix), false);
  assert.deepEqual((await listWorktrees(repo)).map(w => w.branch), ['main']);
});
