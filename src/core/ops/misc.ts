// Continue/abort of unfinished operations, recovery via reflog, identity, repository setup, remotes.
import * as os from 'os';
import { App, isKind } from '../app';
import { GitError } from '../git/exec';
import { Repo } from '../git/repo';
import { Fact } from '../host';
import { t, tn } from '../i18n';
import { ago } from '../util';
import { commitList, dirtyCount, headName, shortHash } from './branch';
import { opInfo } from './catalog';

export function stateName(state: string): string {
  switch (state) {
    case 'merge': return t('Merge');
    case 'rebase': return t('Rebase');
    case 'cherry-pick': return t('Cherry-pick');
    case 'revert': return t('Revert');
    case 'bisect': return t('Bisect');
    default: return '';
  }
}

export async function continueOp(app: App, repo: Repo): Promise<void> {
  const st = await repo.loadStatus();
  if (st.state === 'none' || st.state === 'bisect') return;
  const conflicts = st.files.filter(f => f.kind === 'conflict');
  if (conflicts.length) {
    app.host.notify('warn', app.label(repo) + tn(conflicts.length, '{n} file still has conflicts. Resolve it first (see the "Conflicts" group), then continue.|{n} files still have conflicts. Resolve them first (see the "Conflicts" group), then continue.'), [
      { label: t('How to resolve conflicts'), run: () => app.host.showGuide('conflicts') },
    ]);
    return;
  }
  const name = stateName(st.state);
  const args = st.state === 'merge' ? ['commit', '--no-edit'] : [st.state, '--continue'];
  try {
    await app.host.progress(t('Continuing {0}…', name), () => repo.mutate(args));
  } catch (e) {
    await app.repos.refreshNow(repo, true);
    if (e instanceof GitError && /No changes - did you forget|nothing to commit|is now empty|no changes added/i.test(e.output) && st.state !== 'merge') {
      const skip = await app.host.confirm(t('This step has nothing left to apply'), t('After your resolution the commit being applied has no changes — they are already in the branch. Skip this commit and continue?'), t('Skip and Continue'));
      if (skip) await skipOp(app, repo);
      return;
    }
    app.fail(e, repo);
    return;
  }
  await app.repos.refreshNow(repo, true);
  if (repo.status?.state === 'none') app.host.notify('info', app.label(repo) + t('{0} finished successfully.', name));
}

export async function skipOp(app: App, repo: Repo): Promise<void> {
  const st = repo.status;
  if (!st || st.state === 'none' || st.state === 'merge' || st.state === 'bisect') return;
  await app.run(t('Skipping…'), repo, () => repo.mutate([st.state, '--skip']));
}

export async function abortOp(app: App, repo: Repo): Promise<void> {
  const st = repo.status;
  if (!st || st.state === 'none') return;
  const name = stateName(st.state);
  const info = opInfo('abort');
  const cmd = st.state === 'bisect' ? ['bisect', 'reset'] : [st.state, '--abort'];
  const res = await app.preview({
    op: 'abort',
    title: t('Abort {0}', name),
    danger: 1,
    intro: info.what,
    facts: [
      { kind: 'ok', text: t('Your branch and files return to exactly how they were before the {0} started.', name.toLowerCase()) },
      { kind: 'warn', text: t('Conflict resolutions you already made during this operation will be lost.') },
    ],
    command: 'git ' + cmd.join(' '),
    undo: info.undo,
    confirm: t('Abort {0}', name),
  });
  if (!res) return;
  const ok = await app.run(t('Aborting {0}…', name), repo, async () => {
    await repo.mutate(cmd);
    return true;
  });
  if (ok) app.host.notify('info', app.label(repo) + t('{0} aborted. Everything is as it was before.', name));
}

// ------------------------------------------------------------------ recover (reflog)

function describeReflog(message: string): string {
  let m: RegExpExecArray | null;
  if ((m = /^commit \(amend\): (.*)$/.exec(message))) return t('Amended commit: {0}', m[1]);
  if ((m = /^commit \(initial\): (.*)$/.exec(message))) return t('First commit: {0}', m[1]);
  if ((m = /^commit \(merge\): (.*)$/.exec(message))) return t('Merge commit: {0}', m[1]);
  if ((m = /^commit: (.*)$/.exec(message))) return t('Commit: {0}', m[1]);
  if ((m = /^checkout: moving from (\S+) to (\S+)$/.exec(message))) return t('Switched from {0} to {1}', m[1].length === 40 ? shortHash(m[1]) : m[1], m[2].length === 40 ? shortHash(m[2]) : m[2]);
  if ((m = /^reset: moving to (.*)$/.exec(message))) return t('Reset to {0}', m[1].length === 40 ? shortHash(m[1]) : m[1]);
  if ((m = /^merge (\S+): (.*)$/.exec(message))) return t('Merged {0}', m[1]);
  if ((m = /^pull.*: (.*)$/.exec(message))) return t('Update from server: {0}', m[1]);
  if ((m = /^rebase.*\(finish\)/.exec(message))) return t('Rebase finished');
  if ((m = /^rebase.*\(start\)/.exec(message))) return t('Rebase started');
  if ((m = /^rebase.*\((pick|reword|squash|fixup|continue)\): (.*)$/.exec(message))) return t('Rebase step: {0}', m[2]);
  if ((m = /^cherry-pick: (.*)$/.exec(message))) return t('Cherry-pick: {0}', m[1]);
  if ((m = /^revert: (.*)$/.exec(message))) return t('Revert: {0}', m[1]);
  if (/^clone: /.test(message)) return t('Repository cloned');
  if ((m = /^branch: Created from (.*)$/.exec(message))) return t('Branch created from {0}', m[1]);
  return message;
}

export async function recover(app: App, repo: Repo): Promise<void> {
  const log = await repo.reflog(80);
  if (log.length < 2) {
    app.host.notify('info', app.label(repo) + t('There are no earlier states recorded yet.'));
    return;
  }
  const cur = headName(repo);
  const items = log.slice(1).map(e => ({
    label: describeReflog(e.message),
    description: ago(e.time),
    detail: `${shortHash(e.hash)}  ${e.subject}`,
    icon: 'history',
    value: e.hash,
  }));
  const hash = await app.host.pick(items, {
    title: t('Recover earlier state of {0}', repo.name),
    placeholder: t('Newest first. Pick the moment to return to: the state right AFTER the chosen action'),
  });
  if (!hash) return;
  if (hash === repo.status?.oid) {
    app.host.notify('info', t('The branch already points at this commit.'));
    return;
  }
  const info = opInfo('recover', { cur });
  const [leaving, arriving] = await repo.aheadBehind('HEAD', hash);
  const facts: Fact[] = [{ kind: 'info', text: t('Target commit: {0}', `${shortHash(hash)} ${await repo.subject(hash)}`) }];
  if (arriving) facts.push({ kind: 'ok', text: tn(arriving, '{n} commit will come back to `{0}`:|{n} commits will come back to `{0}`:', cur), items: await commitList(repo, `HEAD..${hash}`, arriving) });
  if (leaving) facts.push({ kind: 'warn', text: tn(leaving, '{n} commit will leave `{0}` (recoverable the same way):|{n} commits will leave `{0}` (recoverable the same way):', cur), items: await commitList(repo, `${hash}..HEAD`, leaving) });
  if (dirtyCount(repo)) facts.push({ kind: 'ok', text: t('Your uncommitted edits are kept. If they would be overwritten, Git refuses and changes nothing.') });
  const detached = !repo.status?.head;
  const cmd = detached ? ['checkout', '--detach', hash] : ['reset', '--keep', hash];
  const res = await app.preview({
    op: 'recover',
    title: t('Recover earlier state'),
    danger: 1,
    intro: info.what,
    facts,
    diagram: info.diagram,
    command: `git ${cmd[0]} ${cmd[1]} ${shortHash(hash)}`,
    undo: info.undo,
    confirm: t('Recover'),
    required: true,
  });
  if (!res) return;
  const prev = repo.status?.oid ?? undefined;
  const ok = await app.run(t('Recovering…'), repo, async () => {
    await repo.mutate(cmd);
    return true;
  });
  if (ok) app.done(repo, t('{0} is back at {1}.', cur, shortHash(hash)), detached ? undefined : prev);
}

// ------------------------------------------------------------------ identity / setup / remotes

/** Asks for user.name / user.email and saves them. Returns true when configured. */
export async function setIdentity(app: App, repo: Repo): Promise<boolean> {
  const name = await app.host.input({
    title: t('Your name for commits (step 1 of 2)'),
    prompt: t('Every commit records who made it. Enter your name as teammates should see it.'),
    value: (await repo.config('user.name')) ?? os.userInfo().username,
    validate: v => (v.trim() ? undefined : t('The name cannot be empty.')),
  });
  if (!name) return false;
  const email = await app.host.input({
    title: t('Your email for commits (step 2 of 2)'),
    prompt: t('Use the email of your GitHub / GitLab account so commits are linked to your profile.'),
    value: (await repo.config('user.email')) ?? '',
    placeholder: 'name@example.com',
    validate: v => (/^\S+@\S+$/.test(v.trim()) ? undefined : t('Enter a valid email address.')),
  });
  if (!email) return false;
  const scope = await app.host.pick(
    [
      { label: t('For all repositories on this computer (recommended)'), detail: 'git config --global', icon: 'globe', value: '--global' },
      { label: t('Only for this repository'), detail: 'git config --local', icon: 'repo', value: '--local' },
    ],
    { title: t('Where to use this name and email?') },
  );
  if (!scope) return false;
  try {
    await repo.mutate(['config', scope, 'user.name', name.trim()]);
    await repo.mutate(['config', scope, 'user.email', email.trim()]);
    return true;
  } catch (e) {
    app.fail(e, repo);
    return false;
  }
}

/** Set by the extension: re-scans the workspace for repositories. */
export const hooks: { rediscover: () => Promise<void> } = { rediscover: async () => undefined };

export async function initRepo(app: App, folder: string): Promise<void> {
  const res = await app.preview({
    op: 'init',
    title: t('Create Git repository'),
    danger: 0,
    intro: t('Starts tracking the folder `{0}` with Git. A hidden `.git` folder is created to store history. **Your files are not changed.**', folder),
    facts: [
      { kind: 'info', text: t('All existing files will appear as "unversioned". Tick the ones you want and make your first commit.') },
      { kind: 'info', text: t('The repository lives only on this computer until you connect a server (GitHub, GitLab…) and push.') },
    ],
    command: 'git init',
    undo: t('Delete the hidden .git folder.'),
    confirm: t('Create Repository'),
    required: true,
  });
  if (!res) return;
  try {
    await app.host.progress(t('Creating repository…'), () => app.git.run(folder, ['init']));
  } catch (e) {
    app.fail(e);
    return;
  }
  await hooks.rediscover();
  app.host.showCommitView();
  app.host.notify('info', t('Repository created. Next step: tick files and make the first commit.'), [{ label: t('Show Me How'), run: () => app.host.showGuide('first-commit') }]);
}

function validUrl(v: string): string | undefined {
  // Azure DevOps addresses may start with the organization ("org@vs-ssh.visualstudio.com:v3/…") and contain "%20".
  return /^(https?:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:|file:\/\/|[A-Za-z]:[\\/]|\/|\.\.?[\\/])\S+$/.test(v.trim()) ? undefined : t('Enter the repository address, e.g. https://github.com/user/project.git');
}

export async function addRemote(app: App, repo: Repo): Promise<void> {
  const remotes = await repo.remotes();
  const url = await app.host.input({
    title: t('Connect a server (remote)'),
    prompt: t('Paste the repository address from GitHub, GitLab or Azure DevOps (the "Clone" button shows it).'),
    placeholder: 'https://github.com/user/project.git',
    validate: validUrl,
  });
  if (!url) return;
  let name = 'origin';
  if (remotes.some(r => r.name === 'origin')) {
    const n = await app.host.input({
      title: t('Name for this server'),
      prompt: t('"origin" is already used. Give this one another short name.'),
      value: 'upstream',
      validate: v => (!/^[\w.-]+$/.test(v) ? t('Use letters, digits, "-" and "_".') : remotes.some(r => r.name === v) ? t('That name is already taken. Choose a different one.') : undefined),
    });
    if (!n) return;
    name = n;
  }
  const ok = await app.run(t('Adding remote…'), repo, async () => {
    await repo.mutate(['remote', 'add', name, url.trim()]);
    return true;
  });
  if (ok) app.host.notify('info', app.label(repo) + t('Server "{0}" connected. Press Push to upload your commits.', name));
}

export async function manageRemotes(app: App, repo: Repo): Promise<void> {
  const remotes = await repo.remotes();
  type Choice = { add: true } | { name: string; url: string };
  const choice = await app.host.pick<Choice>(
    [
      ...remotes.map(r => ({ label: r.name, description: r.url, icon: 'cloud', value: r as Choice })),
      { label: t('Connect a server…'), detail: t('Add the address of a repository on GitHub, GitLab or another server.'), icon: 'add', value: { add: true } as Choice },
    ],
    { title: t('Servers (remotes) of {0}', repo.name), placeholder: t('A "remote" is a copy of the repository on a server') },
  );
  if (!choice) return;
  if ('add' in choice) return addRemote(app, repo);
  const action = await app.host.pick(
    [
      { label: t('Change Address'), icon: 'edit', value: 'url' },
      { label: t('Copy Address'), icon: 'copy', value: 'copy' },
      { label: t('Remove'), detail: t('Forgets this server. Nothing is deleted on the server itself.'), icon: 'trash', value: 'remove' },
    ],
    { title: choice.name },
  );
  if (action === 'copy') app.host.copy(choice.url);
  else if (action === 'url') {
    const url = await app.host.input({ title: t('New address for {0}', choice.name), value: choice.url, validate: validUrl });
    if (url) await app.run(t('Updating remote…'), repo, () => repo.mutate(['remote', 'set-url', choice.name, url.trim()]));
  } else if (action === 'remove') {
    const sure = await app.host.confirm(t('Remove server "{0}"?', choice.name), t('MegaGit will forget this address and the "{0}/…" branches. Nothing is deleted on the server.', choice.name), t('Remove'));
    if (sure) await app.run(t('Removing remote…'), repo, () => repo.mutate(['remote', 'remove', choice.name]));
  }
}

export { isKind };
