// Operations on commits: cherry-pick, revert, reset, undo, reword, squash, drop, tags, patches.
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { App } from '../app';
import { Repo } from '../git/repo';
import { Fact, Variant } from '../host';
import { t, tn } from '../i18n';
import { commitList, dirtyCount, headName, shortHash } from './branch';
import { opInfo } from './catalog';
import { recover } from './misc';

interface RebasePlan {
  actions?: Record<string, string>;
  move?: { after: string; hashes: string[] };
  message?: string;
}

/** How many of the commits in `range` already exist on the server (in the upstream branch). */
async function pushedCount(repo: Repo, range: string): Promise<number> {
  const up = repo.status?.upstream;
  if (!up || !repo.hasRef(up)) return 0;
  const total = await repo.count(range);
  const unpushed = await repo.count(`${range} ^${up}`);
  return total - unpushed;
}

function pushedFact(n: number): Fact {
  return {
    kind: 'danger',
    text: tn(n, '{n} affected commit is already on the server. After this you will need a **force push**, and teammates who have this commit will get conflicts. Prefer "Revert Commit" for shared history.|{n} affected commits are already on the server. After this you will need a **force push**, and teammates who have these commits will get conflicts. Prefer "Revert Commit" for shared history.'),
  };
}

/** Runs `git rebase -i` non-interactively, editing the todo list according to the plan. */
async function scriptedRebase(app: App, repo: Repo, oldest: string, plan: RebasePlan): Promise<void> {
  const parents = await repo.parents(oldest);
  const base = parents.length ? oldest + '^' : '--root';
  const merges = await repo.count(parents.length ? `--merges ${oldest}^..HEAD` : '--merges HEAD');
  if (merges > 0) {
    throw new Error(t('There are merge commits between this commit and the tip of the branch. Rewriting history across merges is risky, so MegaGit does not do it. Use "Revert Commit" instead, or do it from the terminal.'));
  }
  const planFile = path.join(os.tmpdir(), `megagit-plan-${process.pid}-${Date.now()}.json`);
  await fs.writeFile(planFile, JSON.stringify(plan));
  const q = (p: string) => `"${p.replace(/\\/g, '/')}"`;
  const editor = `${q(app.tools.node)} ${q(app.tools.editor)}`;
  try {
    await repo.mutate(['rebase', '-i', '--autostash', base], {
      env: { GIT_SEQUENCE_EDITOR: editor, GIT_EDITOR: editor, MEGAGIT_PLAN: planFile, ELECTRON_RUN_AS_NODE: '1' },
    });
  } finally {
    await fs.unlink(planFile).catch(() => undefined);
  }
}

async function ensureOnBranchTip(app: App, repo: Repo, hash: string): Promise<boolean> {
  if (repo.status?.state !== 'none') {
    app.host.notify('warn', t('Finish or abort the current operation first (see the banner in the Commit view).'));
    return false;
  }
  if (!(await repo.isAncestor(hash, 'HEAD'))) {
    app.host.notify('warn', t('This commit is not part of the current branch ({0}). Checkout the branch that contains it first.', headName(repo)));
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ cherry-pick / revert

/** `hashes` in any order; they are applied oldest first. */
export async function cherryPick(app: App, repo: Repo, hashes: string[]): Promise<void> {
  const cur = headName(repo);
  const ordered = (await repo.read(['rev-list', '--no-walk=sorted', '--reverse', ...hashes])).stdout.split('\n').filter(Boolean);
  const subjects: string[] = [];
  for (const h of ordered.slice(0, 6)) subjects.push(`${shortHash(h)} ${await repo.subject(h)}`);
  const already: string[] = [];
  for (const h of ordered) if (await repo.isAncestor(h, 'HEAD')) already.push(shortHash(h));
  const info = opInfo('cherryPick', { cur });
  const facts: Fact[] = [{ kind: 'info', text: tn(ordered.length, '{n} commit will be copied onto `{0}`:|{n} commits will be copied onto `{0}`:', cur), items: ordered.length > 6 ? [...subjects, tn(ordered.length - 6, '…and {n} more|…and {n} more')] : subjects }];
  if (already.length) facts.push({ kind: 'warn', text: t('Already part of the current branch: {0}. Picking them again usually gives an empty result or a conflict.', already.join(', ')) });
  facts.push({ kind: 'info', text: t('If the changes clash with the current branch, the operation stops and asks you to resolve the conflict. You can abort at any time.') });
  const res = await app.preview({
    op: 'cherryPick',
    title: t('Cherry-pick onto {0}', cur),
    danger: 0,
    intro: info.what,
    facts,
    diagram: info.diagram,
    fields: [{ id: 'x', type: 'checkbox', label: t('Add a "cherry picked from…" line to the message'), value: false, hint: t('Helps to see later where the commit came from.') }],
    command: `git cherry-pick ${ordered.map(shortHash).join(' ')}`,
    undo: info.undo,
    confirm: t('Cherry-pick'),
  });
  if (!res) return;
  const prev = repo.status?.oid ?? undefined;
  const ok = await app.run(t('Cherry-picking…'), repo, async () => {
    for (const h of ordered) {
      const args = ['cherry-pick'];
      if (res.values.x) args.push('-x');
      if ((await repo.parents(h)).length > 1) args.push('-m', '1');
      args.push(h);
      await repo.mutate(args);
    }
    return true;
  });
  if (ok) app.done(repo, tn(ordered.length, 'Copied {n} commit onto {0}.|Copied {n} commits onto {0}.', cur), prev);
}

export async function revert(app: App, repo: Repo, hash: string): Promise<void> {
  const cur = headName(repo);
  const info = opInfo('revert', { cur });
  const subject = await repo.subject(hash);
  const res = await app.preview({
    op: 'revert',
    title: t('Revert commit {0}', shortHash(hash)),
    danger: 0,
    intro: info.what,
    facts: [
      { kind: 'info', text: t('A new commit "Revert \\"{0}\\"" will be added on top of `{1}`.', subject, cur) },
      { kind: 'ok', text: t('History is not rewritten: safe even if the commit is already on the server.') },
    ],
    diagram: info.diagram,
    command: `git revert ${shortHash(hash)}`,
    undo: info.undo,
    confirm: t('Revert'),
  });
  if (!res) return;
  const prev = repo.status?.oid ?? undefined;
  const ok = await app.run(t('Reverting…'), repo, async () => {
    const args = ['revert', '--no-edit'];
    if ((await repo.parents(hash)).length > 1) args.push('-m', '1');
    args.push(hash);
    await repo.mutate(args);
    return true;
  });
  if (ok) app.done(repo, t('Created a commit that undoes "{0}".', subject), prev);
}

// ------------------------------------------------------------------ reset / undo

export async function reset(app: App, repo: Repo, hash: string): Promise<void> {
  const cur = headName(repo);
  if (!repo.status?.head) {
    app.host.notify('warn', t('You are not on a branch, so there is no branch to move. Checkout a branch first.'));
    return;
  }
  const [leaving, arriving] = await repo.aheadBehind('HEAD', hash);
  if (leaving === 0 && arriving === 0) {
    app.host.notify('info', t('The branch already points at this commit.'));
    return;
  }
  const info = opInfo('reset', { cur });
  const facts: Fact[] = [];
  if (leaving) {
    facts.push({ kind: 'warn', text: tn(leaving, '{n} commit will leave branch `{0}`:|{n} commits will leave branch `{0}`:', cur), items: await commitList(repo, `${hash}..HEAD`, leaving) });
    const pushed = await pushedCount(repo, `${hash}..HEAD`);
    if (pushed) facts.push(pushedFact(pushed));
  }
  if (arriving) facts.push({ kind: 'info', text: tn(arriving, 'The branch will gain {n} commit it does not have now.|The branch will gain {n} commits it does not have now.') });
  const dirty = dirtyCount(repo);
  const dirtyText = dirty ? ' ' + tn(dirty, 'Your {n} uncommitted changed file will ALSO be deleted.|Your {n} uncommitted changed files will ALSO be deleted.') : '';
  const cmd = (m: string) => `git reset --${m} ${shortHash(hash)}`;
  const cases: Record<string, Variant> = {
    soft: { command: cmd('soft'), danger: 1, facts: [{ kind: 'ok', text: t('The changes from the removed commits stay in your files, **ticked** and ready to be committed again. Nothing is lost.') }] },
    mixed: { command: cmd('mixed'), danger: 1, facts: [{ kind: 'ok', text: t('The changes from the removed commits stay in your files, **not ticked**. Nothing is lost.') }] },
    keep: { command: cmd('keep'), danger: 2, facts: [{ kind: 'danger', text: t('The changes from the removed commits are deleted from your files. Your own uncommitted edits are kept; if they would be affected, Git refuses and changes nothing.') }] },
    hard: { command: cmd('hard'), danger: 2, facts: [{ kind: 'danger', text: t('The changes from the removed commits are DELETED from your files.') + dirtyText }] },
  };
  const res = await app.preview({
    op: 'reset',
    title: t('Reset {0} to {1}', cur, shortHash(hash)),
    danger: 2,
    intro: info.what,
    facts,
    diagram: info.diagram,
    fields: [
      {
        id: 'mode',
        type: 'radio',
        label: t('What to do with the changes of the removed commits'),
        value: 'mixed',
        options: [
          { value: 'soft', label: t('Soft — keep, ticked for commit') },
          { value: 'mixed', label: t('Mixed — keep, not ticked'), hint: t('The usual choice.') },
          { value: 'keep', label: t('Keep — delete them, but protect my uncommitted edits'), danger: true },
          { value: 'hard', label: t('Hard — delete everything'), danger: true },
        ],
      },
    ],
    variants: { field: 'mode', cases },
    undo: info.undo,
    confirm: t('Reset'),
  });
  if (!res) return;
  const mode = String(res.values.mode);
  const prev = repo.status.oid ?? '';
  const ok = await app.run(t('Resetting {0}…', cur), repo, async () => {
    await repo.mutate(['reset', '--' + mode, hash]);
    return true;
  });
  if (ok) {
    app.host.notify('info', app.label(repo) + t('{0} now points at {1}. Changed your mind? "Recover Earlier State" brings the commits back.', cur, shortHash(hash)), [
      { label: t('Recover…'), run: () => recover(app, repo) },
      { label: t('Copy Old Position'), run: () => app.host.copy(prev) },
    ]);
  }
}

export async function undoCommit(app: App, repo: Repo): Promise<void> {
  const st = repo.status;
  if (!st?.oid) {
    app.host.notify('info', t('There are no commits to undo yet.'));
    return;
  }
  if (st.state !== 'none') {
    app.host.notify('warn', t('Finish or abort the current operation first (see the banner in the Commit view).'));
    return;
  }
  const cur = headName(repo);
  const info = opInfo('undoCommit', { cur });
  const message = await repo.message('HEAD');
  const parents = await repo.parents('HEAD');
  if (parents.length > 1) {
    app.host.notify('warn', t('The last commit is a merge. To undo a merge use "Reset Current Branch to Here" on the commit before it, or "Recover Earlier State".'));
    return;
  }
  const facts: Fact[] = [
    { kind: 'info', text: t('Commit to undo: {0}', message.split('\n')[0]) },
    { kind: 'ok', text: t('Its changes return to your files, ticked. The message is put back into the commit box.') },
  ];
  if (parents.length && (await pushedCount(repo, 'HEAD~1..HEAD'))) facts.push(pushedFact(1));
  const res = await app.preview({
    op: 'undoCommit',
    title: t('Undo last commit'),
    danger: 1,
    intro: info.what,
    facts,
    diagram: info.diagram,
    command: parents.length ? 'git reset --soft HEAD~1' : 'git update-ref -d HEAD',
    undo: info.undo,
    confirm: t('Undo Commit'),
  });
  if (!res) return;
  const ok = await app.run(t('Undoing commit…'), repo, async () => {
    if (parents.length) await repo.mutate(['reset', '--soft', 'HEAD~1']);
    else await repo.mutate(['update-ref', '-d', 'HEAD']);
    return true;
  });
  if (ok) {
    app.onMessage.fire(message);
    app.host.notify('info', app.label(repo) + t('Commit undone. Its changes are back in the Commit view, ready to be committed again.'), [{ label: t('Open Commit View'), run: () => app.host.showCommitView() }]);
  }
}

// ------------------------------------------------------------------ rewrite: reword / squash / drop

export async function reword(app: App, repo: Repo, hash: string): Promise<void> {
  if (!(await ensureOnBranchTip(app, repo, hash))) return;
  const cur = headName(repo);
  const info = opInfo('reword', { cur });
  const message = await repo.message(hash);
  const isHead = hash === repo.status?.oid;
  const facts: Fact[] = [];
  const pushed = await pushedCount(repo, `${hash}~1..HEAD`).catch(() => 0);
  if (pushed) facts.push(pushedFact(pushed));
  if (!isHead) facts.push({ kind: 'info', text: t('This is not the last commit, so it and every commit after it will be re-created (new IDs). The content of your files does not change.') });
  const res = await app.preview({
    op: 'reword',
    title: t('Edit message of {0}', shortHash(hash)),
    danger: 1,
    intro: info.what,
    facts,
    diagram: isHead ? undefined : info.diagram,
    fields: [{ id: 'message', type: 'textarea', label: t('Commit message'), value: message, check: 'required' }],
    command: isHead ? 'git commit --amend --only -m <message>' : `git rebase -i ${shortHash(hash)}~1   (reword)`,
    undo: info.undo,
    confirm: t('Save Message'),
    required: true,
  });
  if (!res) return;
  const next = String(res.values.message).trim();
  if (!next || next === message) return;
  const prev = repo.status?.oid ?? undefined;
  const ok = await app.run(t('Rewording commit…'), repo, async () => {
    if (isHead) await repo.mutate(['commit', '--amend', '--only', '-F', '-'], { input: next });
    else await scriptedRebase(app, repo, hash, { actions: { [hash]: 'reword' }, message: next });
    return true;
  });
  if (ok) app.done(repo, t('Commit message changed.'), prev);
}

export async function drop(app: App, repo: Repo, hash: string): Promise<void> {
  if (!(await ensureOnBranchTip(app, repo, hash))) return;
  const cur = headName(repo);
  const info = opInfo('drop', { cur });
  const subject = await repo.subject(hash);
  const parents = await repo.parents(hash);
  if (parents.length > 1) {
    app.host.notify('warn', t('This is a merge commit; it cannot be dropped. Use "Revert Commit" to cancel its effect.'));
    return;
  }
  const files = parents.length ? (await repo.read(['diff', '--name-only', hash + '^', hash])).stdout.split('\n').filter(Boolean) : [];
  const facts: Fact[] = [
    { kind: 'danger', text: t('Commit "{0}" and its changes will be removed from `{1}`.', subject, cur) + (files.length ? ' ' + tn(files.length, 'Affected: {n} file.|Affected: {n} files.') : ''), items: files.slice(0, 6) },
  ];
  const pushed = await pushedCount(repo, parents.length ? `${hash}~1..HEAD` : 'HEAD');
  if (pushed) facts.push(pushedFact(pushed));
  facts.push({ kind: 'info', text: t('If later commits depend on these changes, Git will stop with a conflict. You can abort.') });
  const res = await app.preview({
    op: 'drop',
    title: t('Drop commit {0}', shortHash(hash)),
    danger: 2,
    intro: info.what,
    facts,
    diagram: info.diagram,
    command: `git rebase -i ${shortHash(hash)}~1   (drop)`,
    undo: info.undo,
    confirm: t('Drop Commit'),
  });
  if (!res) return;
  const prev = repo.status?.oid ?? undefined;
  const ok = await app.run(t('Dropping commit…'), repo, async () => {
    await scriptedRebase(app, repo, hash, { actions: { [hash]: 'drop' } });
    return true;
  });
  if (ok) app.done(repo, t('Commit "{0}" dropped.', subject), prev);
}

export async function squash(app: App, repo: Repo, hashes: string[]): Promise<void> {
  if (hashes.length < 2) {
    app.host.notify('info', t('Select two or more commits to squash (hold Ctrl or Shift and click).'));
    return;
  }
  // Oldest first, following ancestry.
  const sorted = [...hashes];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (await repo.isAncestor(sorted[j], sorted[i])) [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
    }
  }
  const oldest = sorted[0];
  for (const h of sorted) if (!(await ensureOnBranchTip(app, repo, h))) return;
  const cur = headName(repo);
  const info = opInfo('squash', { cur });
  const messages: string[] = [];
  for (const h of sorted) messages.push(await repo.message(h));
  const facts: Fact[] = [{ kind: 'info', text: tn(sorted.length, '{n} commit will become one:|{n} commits will become one:'), items: messages.map((m, i) => `${shortHash(sorted[i])} ${m.split('\n')[0]}`) }];
  const pushed = await pushedCount(repo, (await repo.parents(oldest)).length ? `${oldest}~1..HEAD` : 'HEAD');
  if (pushed) facts.push(pushedFact(pushed));
  const res = await app.preview({
    op: 'squash',
    title: t('Squash {0} commits', sorted.length),
    danger: 1,
    intro: info.what,
    facts,
    diagram: info.diagram,
    fields: [{ id: 'message', type: 'textarea', label: t('Message of the combined commit'), value: messages.join('\n\n'), check: 'required' }],
    command: `git rebase -i ${shortHash(oldest)}~1   (squash)`,
    undo: info.undo,
    confirm: t('Squash'),
    required: true,
  });
  if (!res) return;
  const message = String(res.values.message).trim();
  const actions: Record<string, string> = {};
  for (const h of sorted.slice(1)) actions[h] = 'squash';
  const prev = repo.status?.oid ?? undefined;
  const ok = await app.run(t('Squashing commits…'), repo, async () => {
    await scriptedRebase(app, repo, oldest, { actions, move: { after: oldest, hashes: sorted.slice(1) }, message });
    return true;
  });
  if (ok) app.done(repo, tn(sorted.length, 'Squashed {n} commit into one.|Squashed {n} commits into one.'), prev);
}

// ------------------------------------------------------------------ tags / patch

export async function createTag(app: App, repo: Repo, at?: string): Promise<void> {
  const hash = (await repo.resolve(at ?? 'HEAD')) ?? '';
  if (!hash) return;
  const info = opInfo('tag', { cur: headName(repo) });
  const res = await app.preview({
    op: 'tag',
    title: t('New tag on {0}', shortHash(hash)),
    danger: 0,
    intro: info.what,
    facts: [{ kind: 'info', text: t('Commit: {0}', await repo.subject(hash)) }],
    diagram: info.diagram,
    fields: [
      { id: 'name', type: 'text', label: t('Tag name'), value: '', placeholder: t('for example: v1.2.0'), check: 'tag', taken: repo.refs.filter(r => r.kind === 'tag').map(r => r.name) },
      { id: 'message', type: 'text', label: t('Description (optional)'), value: '', placeholder: t('What is special about this version?') },
      { id: 'push', type: 'checkbox', label: t('Push the tag to the server'), value: false, hint: t('Without this the tag exists only on your computer.') },
    ],
    command: `git tag <name> ${shortHash(hash)}`,
    undo: info.undo,
    confirm: t('Create Tag'),
    required: true,
  });
  if (!res) return;
  const name = String(res.values.name).trim();
  const msg = String(res.values.message).trim();
  const ok = await app.run(t('Creating tag…'), repo, async () => {
    await repo.mutate(msg ? ['tag', '-a', name, '-m', msg, hash] : ['tag', name, hash]);
    if (res.values.push) {
      const remotes = await repo.remotes();
      const remote = remotes.find(r => r.name === 'origin')?.name ?? remotes[0]?.name;
      if (remote) await repo.mutate(['push', remote, 'refs/tags/' + name]);
    }
    return true;
  });
  if (ok) app.host.notify('info', app.label(repo) + t('Tag {0} created.', name));
}

export async function deleteTag(app: App, repo: Repo, name: string): Promise<void> {
  const sure = await app.host.confirm(t('Delete tag {0}?', name), t('The tag is removed from this computer. The commit itself is not affected. If the tag was pushed, it stays on the server.'), t('Delete Tag'));
  if (!sure) return;
  await app.run(t('Deleting tag…'), repo, () => repo.mutate(['tag', '-d', name]));
}

export async function pushTag(app: App, repo: Repo, name: string): Promise<void> {
  const remotes = await repo.remotes();
  const remote = remotes.find(r => r.name === 'origin')?.name ?? remotes[0]?.name;
  if (!remote) {
    app.host.notify('warn', t('This repository has no server configured.'));
    return;
  }
  const ok = await app.run(t('Pushing tag…'), repo, async () => {
    await repo.mutate(['push', remote, 'refs/tags/' + name]);
    return true;
  });
  if (ok) app.host.notify('info', t('Tag {0} pushed to {1}.', name, remote));
}

export async function createPatch(app: App, repo: Repo, hashes: string[], toClipboard: boolean): Promise<void> {
  let text = '';
  for (const h of [...hashes].reverse()) text += (await repo.read(['format-patch', '--stdout', '-1', h])).stdout;
  if (toClipboard) {
    app.host.copy(text);
    app.host.notify('info', t('Patch copied to the clipboard.'));
  } else {
    await app.host.saveFile(`${shortHash(hashes[0])}.patch`, text);
  }
}
