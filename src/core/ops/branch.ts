import { App, isKind } from '../app';
import { conflictFact } from '../git/predict';
import { Repo } from '../git/repo';
import { Fact } from '../host';
import { t, tn } from '../i18n';
import { clip } from '../util';
import { opInfo } from './catalog';
import { createPullRequest } from './web';

/** Number of changed tracked files (uncommitted work that an operation could touch). */
export function dirtyCount(repo: Repo): number {
  return repo.status?.files.filter(f => f.kind !== 'untracked').length ?? 0;
}

export function shortHash(h: string): string {
  return h.slice(0, 8);
}

/** Display name of what HEAD currently is. */
export function headName(repo: Repo): string {
  return repo.status?.head ?? (repo.status?.oid ? shortHash(repo.status.oid) : 'HEAD');
}

async function commitList(repo: Repo, range: string, total: number): Promise<string[]> {
  const subjects = await repo.subjects(range, 6);
  return total > subjects.length ? [...subjects, tn(total - subjects.length, '…and {n} more|…and {n} more')] : subjects;
}

// ------------------------------------------------------------------ checkout

export async function checkout(app: App, repo: Repo, name: string): Promise<boolean> {
  const ref = repo.findRef(name);
  if (!ref || ref.kind === 'tag') return checkoutRevision(app, repo, name);
  if (ref.kind === 'head' && ref.current) {
    app.host.notify('info', app.label(repo) + t('You are already on {0}.', name));
    return true;
  }
  let args: string[];
  let target = name;
  const facts: Fact[] = [];
  if (ref.kind === 'remote') {
    target = name.slice(name.indexOf('/') + 1);
    if (repo.refs.some(r => r.kind === 'head' && r.name === target)) {
      args = ['checkout', target];
      facts.push({ kind: 'info', text: t('You already have a local branch `{0}` for this server branch; it will be opened. Use Update afterwards to get the latest commits.', target) });
    } else {
      args = ['checkout', '-b', target, '--track', name];
      facts.push({ kind: 'info', text: t('A local branch `{0}` will be created. It follows `{1}`: Update and Push will work with it automatically.', target, name) });
    }
  } else {
    args = ['checkout', name];
  }
  const dirty = dirtyCount(repo);
  if (dirty) {
    facts.push({
      kind: 'info',
      text: tn(dirty, 'You have {n} uncommitted changed file. It stays as it is and comes with you to the other branch.|You have {n} uncommitted changed files. They stay as they are and come with you to the other branch.') +
        ' ' + t('If they clash with the other branch, you will be asked what to do — nothing is lost silently.'),
    });
  } else {
    facts.push({ kind: 'ok', text: t('No uncommitted changes: the switch is completely safe.') });
  }
  const info = opInfo('checkout', { cur: headName(repo), other: target });
  const res = await app.preview({
    op: 'checkout',
    title: t('Checkout {0}', target),
    danger: 0,
    intro: info.what,
    facts,
    diagram: info.diagram,
    command: 'git ' + args.join(' '),
    undo: info.undo,
    confirm: t('Checkout'),
  });
  if (!res) return false;
  return runCheckout(app, repo, args, target);
}

async function runCheckout(app: App, repo: Repo, args: string[], target: string): Promise<boolean> {
  const prev = repo.status?.head;
  try {
    await app.host.progress(t('Checking out {0}…', target), () => repo.mutate(args));
  } catch (e) {
    if (!isKind(e, 'dirty')) {
      app.fail(e, repo);
      await app.repos.refreshNow(repo, true);
      return false;
    }
    const choice = await app.host.pick(
      [
        { label: t('Smart Checkout (recommended)'), detail: t('Puts your changes on the shelf, switches the branch, then brings the changes back.'), icon: 'sparkle', value: 'smart' },
        { label: t('Force Checkout'), detail: t('Switches the branch and DELETES your uncommitted changes in the clashing files.'), icon: 'warning', value: 'force' },
      ],
      { title: t('Your uncommitted changes clash with {0}', target), placeholder: t('Choose how to continue (Esc — stay on the current branch, nothing changes)') },
    );
    if (!choice) return false;
    if (choice === 'force') {
      const sure = await app.host.confirm(t('Delete uncommitted changes and switch to {0}?', target), t('Your uncommitted edits in the clashing files will be lost. This cannot be undone.'), t('Delete Changes and Checkout'));
      if (!sure) return false;
      const ok = await app.run(t('Checking out {0}…', target), repo, async () => {
        await repo.mutate([args[0], '-f', ...args.slice(1)]);
        return true;
      });
      if (!ok) return false;
    } else {
      const ok = await app.run(t('Smart checkout of {0}…', target), repo, async () => {
        await repo.mutate(['stash', 'push', '--include-untracked', '-m', 'MegaGit: smart checkout']);
        try {
          await repo.mutate(args);
        } catch (e2) {
          await repo.mutate(['stash', 'pop']).catch(() => undefined);
          throw e2;
        }
        await repo.mutate(['stash', 'pop']);
        return true;
      });
      if (!ok) return false;
    }
  }
  await app.repos.refreshNow(repo, true);
  const actions = prev && prev !== target ? [{ label: t('Switch Back to {0}', prev), run: () => runCheckout(app, repo, ['checkout', prev], prev) }] : [];
  app.host.notify('info', app.label(repo) + t('Now on branch {0}. Files in the folder match this branch.', target), actions);
  return true;
}

export async function checkoutRevision(app: App, repo: Repo, rev: string): Promise<boolean> {
  const hash = await repo.resolve(rev);
  if (!hash) {
    app.host.notify('error', t('Revision "{0}" was not found in {1}.', rev, repo.name));
    return false;
  }
  const info = opInfo('checkoutRevision', { cur: headName(repo) });
  const label = repo.findRef(rev)?.kind === 'tag' ? rev : shortHash(hash);
  const res = await app.preview({
    op: 'checkoutRevision',
    title: t('Checkout revision {0}', label),
    danger: 1,
    intro: info.what,
    facts: [
      { kind: 'info', text: t('Commit: {0}', await repo.subject(hash)) },
      { kind: 'warn', text: t('You will not be on any branch. Want to make changes from here? Use "New Branch" on this commit instead.') },
    ],
    diagram: info.diagram,
    command: `git checkout --detach ${shortHash(hash)}`,
    undo: info.undo,
    confirm: t('Checkout Revision'),
  });
  if (!res) return false;
  const prev = repo.status?.head;
  const ok = await app.run(t('Checking out {0}…', label), repo, async () => {
    await repo.mutate(['checkout', '--detach', hash]);
    return true;
  });
  if (!ok) return false;
  app.host.notify(
    'info',
    app.label(repo) + t('Files now show revision {0}. You are not on a branch.', label),
    prev ? [{ label: t('Switch Back to {0}', prev), run: () => runCheckout(app, repo, ['checkout', prev], prev) }] : [],
  );
  return true;
}

/** Checks out a branch with the same name in every repository that has it. */
export async function checkoutEverywhere(app: App, name: string): Promise<void> {
  const repos = app.repos.repos.filter(r => r.refs.some(x => x.kind === 'head' && x.name === name) && r.status?.head !== name);
  if (!repos.length) {
    app.host.notify('info', t('All repositories that have branch {0} are already on it.', name));
    return;
  }
  const res = await app.preview({
    op: 'checkoutAll',
    title: t('Checkout {0} in several repositories', name),
    danger: 0,
    intro: t('Switches every ticked repository to branch `{0}`. Repositories that do not have this branch are not touched.', name),
    list: {
      title: t('Repositories'),
      items: repos.map(r => ({ id: String(r.id), label: r.name, desc: `${headName(r)} → ${name}`, checked: true, warn: dirtyCount(r) ? tn(dirtyCount(r), '{n} uncommitted file|{n} uncommitted files') : undefined })),
    },
    command: `git checkout ${name}`,
    confirm: t('Checkout'),
    required: true,
  });
  if (!res) return;
  const failed: string[] = [];
  let done = 0;
  await app.host.progress(t('Checking out {0}…', name), async () => {
    for (const r of repos.filter(x => res.checked.includes(String(x.id)))) {
      try {
        await r.mutate(['checkout', name]);
        done++;
      } catch {
        failed.push(r.name);
      }
      await app.repos.refreshNow(r, true);
    }
  });
  if (failed.length) {
    app.host.notify('warn', t('Switched {0} repositories to {1}. Could not switch: {2} (uncommitted changes clash — open the branch menu of that repository and use Smart Checkout).', done, name, failed.join(', ')));
  } else {
    app.host.notify('info', tn(done, 'Switched {n} repository to {0}.|Switched {n} repositories to {0}.', name));
  }
}

// ------------------------------------------------------------------ new / rename / delete

/**
 * Creates a branch. `from` is a ref or hash (default: current HEAD). When there are several repositories
 * and no explicit start point, the branch can be created in many of them at once.
 */
export async function newBranch(app: App, repo: Repo, from?: string): Promise<void> {
  const many = !from && app.multi;
  const fromLabel = from ? (repo.findRef(from) ? from : shortHash(from)) : headName(repo);
  const info = opInfo('newBranch', { cur: fromLabel });
  const taken = many ? [] : repo.refs.filter(r => r.kind === 'head').map(r => r.name);
  const res = await app.preview({
    op: 'newBranch',
    title: from ? t('New branch from {0}', fromLabel) : t('New branch'),
    danger: 0,
    intro: info.what,
    diagram: info.diagram,
    fields: [
      { id: 'name', type: 'text', label: t('Branch name'), value: '', placeholder: t('for example: feature/login-page'), check: 'branch', taken, hint: t('Short, without spaces. A common style: feature/…, bugfix/…') },
      { id: 'checkout', type: 'checkbox', label: t('Switch to the new branch right away'), value: true, hint: t('Recommended: your next commits will go to the new branch.') },
    ],
    list: many
      ? {
          title: t('Create in repositories'),
          items: app.repos.repos.map(r => ({ id: String(r.id), label: r.name, desc: t('from {0}', headName(r)), checked: r === repo || r.status?.head === repo.status?.head })),
        }
      : undefined,
    variants: { field: 'checkout', cases: { true: { command: `git checkout -b <name>${from ? ' ' + fromLabel : ''}` }, false: { command: `git branch <name>${from ? ' ' + fromLabel : ''}` } } },
    undo: info.undo,
    confirm: t('Create Branch'),
    required: true,
  });
  if (!res) return;
  const name = String(res.values.name).trim();
  const switchTo = !!res.values.checkout;
  const targets = many ? app.repos.repos.filter(r => res.checked.includes(String(r.id))) : [repo];
  if (!targets.length) return;
  const ok = await app.run(t('Creating branch {0}…', name), targets, async () => {
    for (const r of targets) {
      const args = switchTo ? ['checkout', '-b', name] : ['branch', name];
      if (from) args.push(from);
      await r.mutate(args);
    }
    return true;
  });
  if (ok) {
    app.host.notify('info', switchTo ? t('Branch {0} created. You are on it now — new commits go here.', name) : t('Branch {0} created. You are still on {1}.', name, headName(repo)));
  }
}

export async function renameBranch(app: App, repo: Repo, name: string): Promise<void> {
  const info = opInfo('renameBranch');
  const ref = repo.findRef(name);
  const facts: Fact[] = [];
  if (ref?.upstream && !ref.gone) facts.push({ kind: 'warn', text: t('The branch on the server (`{0}`) keeps its old name. Pushing will create a new server branch with the new name.', ref.upstream) });
  const res = await app.preview({
    op: 'renameBranch',
    title: t('Rename branch {0}', name),
    danger: 0,
    intro: info.what,
    facts,
    fields: [{ id: 'name', type: 'text', label: t('New name'), value: name, check: 'branch', taken: repo.refs.filter(r => r.kind === 'head' && r.name !== name).map(r => r.name) }],
    command: `git branch -m ${name} <new-name>`,
    undo: info.undo,
    confirm: t('Rename'),
    required: true,
  });
  if (!res) return;
  const next = String(res.values.name).trim();
  if (next === name) return;
  await app.run(t('Renaming branch…'), repo, () => repo.mutate(['branch', '-m', name, next]));
}

export async function deleteBranch(app: App, repo: Repo, name: string): Promise<void> {
  const ref = repo.findRef(name);
  if (!ref) return;
  const info = opInfo('deleteBranch', { cur: headName(repo), other: name });
  if (ref.kind === 'remote') {
    const slash = name.indexOf('/');
    const remote = name.slice(0, slash);
    const branch = name.slice(slash + 1);
    const res = await app.preview({
      op: 'deleteRemoteBranch',
      title: t('Delete branch {0} on the server', name),
      danger: 2,
      intro: t('Deletes the branch from the server **for everyone**. Teammates who have this branch keep their local copies.'),
      facts: [{ kind: 'danger', text: t('Make sure nobody else is still working on `{0}`.', branch) }],
      command: `git push ${remote} --delete ${branch}`,
      undo: t('Push the branch again from a computer that still has it.'),
      confirm: t('Delete on Server'),
    });
    if (!res) return;
    await app.run(t('Deleting {0}…', name), repo, () => repo.mutate(['push', remote, '--delete', branch]));
    return;
  }
  if (ref.current) {
    app.host.notify('warn', t('You are on branch {0} now, so it cannot be deleted. Switch to another branch first.', name));
    return;
  }
  // Commits that exist only in this branch (nowhere else, not even on the server).
  const range = [name, '--not', `--exclude=${name}`, '--branches', '--remotes'];
  const lostRes = await repo.read(['rev-list', '--count', ...range], { ok: [128, 129] });
  const lost = lostRes.code === 0 ? +lostRes.stdout.trim() : 0;
  const facts: Fact[] = [];
  if (lost) {
    const subj = await repo.read(['log', '--format=%h %s', '-n6', ...range], { ok: [128, 129] });
    const items = subj.stdout.split('\n').filter(Boolean);
    facts.push({
      kind: 'danger',
      text: tn(lost, '{n} commit exists only in this branch and will disappear from the log:|{n} commits exist only in this branch and will disappear from the log:'),
      items: lost > items.length ? [...items, tn(lost - items.length, '…and {n} more|…and {n} more')] : items,
    });
  } else {
    facts.push({ kind: 'ok', text: t('Every commit of this branch is also in another branch or on the server. No work will be lost.') });
  }
  const fields = ref.upstream && !ref.gone ? [{ id: 'remote', type: 'checkbox' as const, label: t('Also delete `{0}` on the server', ref.upstream), value: false, hint: t('Removes the branch for everyone. Leave unticked if unsure.') }] : [];
  const res = await app.preview({
    op: 'deleteBranch',
    title: t('Delete branch {0}', name),
    danger: lost ? 2 : 1,
    intro: info.what,
    facts,
    diagram: lost ? info.diagram : undefined,
    fields,
    command: `git branch -D ${name}`,
    undo: info.undo,
    confirm: t('Delete Branch'),
  });
  if (!res) return;
  const hash = ref.hash;
  const ok = await app.run(t('Deleting branch {0}…', name), repo, async () => {
    await repo.mutate(['branch', '-D', name]);
    if (res.values.remote && ref.upstream) {
      const slash = ref.upstream.indexOf('/');
      await repo.mutate(['push', ref.upstream.slice(0, slash), '--delete', ref.upstream.slice(slash + 1)]);
    }
    return true;
  });
  if (ok) {
    app.host.notify('info', app.label(repo) + t('Branch {0} deleted.', name), [
      { label: t('Restore'), run: () => app.run(t('Restoring branch…'), repo, () => repo.mutate(['branch', name, hash])) },
    ]);
  }
}

// ------------------------------------------------------------------ merge / rebase

export async function merge(app: App, repo: Repo, name: string): Promise<void> {
  const cur = headName(repo);
  const [mine, theirs] = await repo.aheadBehind('HEAD', name);
  if (theirs === 0) {
    app.host.notify('info', app.label(repo) + t('Nothing to merge: {0} already contains everything from {1}.', cur, name));
    return;
  }
  const ff = mine === 0;
  const info = opInfo(ff ? 'mergeFf' : 'merge', { cur, other: name });
  const facts: Fact[] = [
    { kind: 'info', text: tn(theirs, '{n} commit from `{0}` will be added to `{1}`:|{n} commits from `{0}` will be added to `{1}`:', name, cur), items: await commitList(repo, `HEAD..${name}`, theirs) },
    ff
      ? { kind: 'ok', text: t('`{0}` has no commits of its own, so it simply moves forward. No merge commit, no conflicts possible.', cur) }
      : { kind: 'info', text: tn(mine, '`{0}` has {n} commit of its own. A merge commit will join both lines. Conflicts are possible if the same lines were changed.|`{0}` has {n} commits of its own. A merge commit will join both lines. Conflicts are possible if the same lines were changed.', cur) },
  ];
  // Try the merge in memory: a certain answer instead of "conflicts are possible".
  const predicted = ff ? undefined : await conflictFact(repo, 'HEAD', name);
  if (predicted) facts.push(predicted);
  const dirty = dirtyCount(repo);
  if (dirty) facts.push({ kind: 'warn', text: tn(dirty, 'You have {n} uncommitted changed file. Git will refuse to merge if it is affected — commit or stash first for a calm merge.|You have {n} uncommitted changed files. Git will refuse to merge if they are affected — commit or stash first for a calm merge.') });
  const res = await app.preview({
    op: 'merge',
    title: t('Merge {0} into {1}', name, cur),
    danger: 0,
    intro: opInfo('merge').what,
    facts,
    diagram: info.diagram,
    fields: [
      {
        id: 'mode',
        type: 'radio',
        label: t('How to merge'),
        value: 'default',
        options: [
          { value: 'default', label: t('Default'), hint: ff ? t('Fast-forward: just move the branch.') : t('Create a merge commit.') },
          { value: 'no-ff', label: t('Always create a merge commit'), hint: t('Keeps a visible "bump" in history showing where the branch was merged.') },
          { value: 'squash', label: t('Squash'), hint: t('Bring all changes as uncommitted changes, without the individual commits. You commit them yourself.') },
        ],
      },
    ],
    variants: {
      field: 'mode',
      cases: {
        default: { command: `git merge ${name}` },
        'no-ff': { command: `git merge --no-ff ${name}`, diagram: opInfo('merge', { cur, other: name }).diagram },
        squash: { command: `git merge --squash ${name}`, diagram: undefined },
      },
    },
    undo: info.undo,
    confirm: t('Merge'),
  });
  if (!res) return;
  const mode = String(res.values.mode);
  const args = ['merge', '--no-edit'];
  if (mode === 'no-ff') args.push('--no-ff');
  if (mode === 'squash') args.splice(1, 1, '--squash');
  args.push(name);
  const prev = repo.status?.oid ?? undefined;
  const ok = await app.run(t('Merging {0} into {1}…', name, cur), repo, async () => {
    await repo.mutate(args);
    return true;
  });
  if (!ok) return;
  if (mode === 'squash') {
    app.host.notify('info', app.label(repo) + t('Changes from {0} are in your files, ticked and ready. Review them and press Commit.', name), [{ label: t('Open Commit View'), run: () => app.host.showCommitView() }]);
  } else {
    app.done(repo, t('Merged {0} into {1}.', name, cur), prev);
  }
}

export async function rebase(app: App, repo: Repo, onto: string): Promise<void> {
  if (!repo.status?.head) {
    app.host.notify('warn', t('You are not on a branch, so there is nothing to rebase. Checkout a branch first.'));
    return;
  }
  const cur = repo.status.head;
  const [mine, theirs] = await repo.aheadBehind('HEAD', onto);
  if (theirs === 0) {
    app.host.notify('info', app.label(repo) + t('Nothing to do: {0} already starts from the tip of {1}.', cur, onto));
    return;
  }
  const info = opInfo('rebase', { cur, other: onto });
  const facts: Fact[] = [];
  if (mine === 0) {
    facts.push({ kind: 'ok', text: t('`{0}` has no commits of its own, so it simply moves forward to `{1}`.', cur, onto) });
  } else {
    facts.push({ kind: 'info', text: tn(mine, '{n} commit of `{0}` will be re-created on top of `{1}`:|{n} commits of `{0}` will be re-created on top of `{1}`:', cur, onto), items: await commitList(repo, `${onto}..HEAD`, mine) });
    if (repo.status.upstream) {
      const unpushed = await repo.count(`HEAD ^${onto} ^${repo.status.upstream}`);
      const pushed = mine - unpushed;
      if (pushed > 0) {
        facts.push({ kind: 'danger', text: tn(pushed, '{n} of these commits is already on the server. After the rebase a normal push will be rejected and you will need a **force push**. Do this only on a branch nobody else uses.|{n} of these commits are already on the server. After the rebase a normal push will be rejected and you will need a **force push**. Do this only on a branch nobody else uses.') });
      }
    }
    facts.push((await conflictFact(repo, 'HEAD', onto, true)) ?? { kind: 'info', text: t('If the same lines were changed on both sides, the rebase stops on that commit and asks you to resolve the conflict. You can always abort.') });
  }
  if (dirtyCount(repo)) facts.push({ kind: 'info', text: t('Your uncommitted changes will be put aside automatically and returned after the rebase.') });
  const res = await app.preview({
    op: 'rebase',
    title: t('Rebase {0} onto {1}', cur, onto),
    danger: 1,
    intro: info.what,
    facts,
    diagram: info.diagram,
    command: `git rebase --autostash ${onto}`,
    undo: info.undo,
    confirm: t('Rebase'),
  });
  if (!res) return;
  const prev = repo.status.oid ?? undefined;
  const ok = await app.run(t('Rebasing {0} onto {1}…', cur, onto), repo, async () => {
    await repo.mutate(['rebase', '--autostash', onto]);
    return true;
  });
  if (ok) app.done(repo, t('Rebased {0} onto {1}.', cur, onto), prev);
}

/** Lines for consequences lists. */
export { clip, commitList };

/**
 * For protected branches (branch policies in Azure DevOps, protected branches in GitHub / GitLab):
 * the commits made directly on the branch move to a new branch, and the branch returns to what the server has.
 */
export async function moveToNewBranch(app: App, repo: Repo): Promise<void> {
  const st = repo.status;
  const cur = st?.head;
  const up = st?.upstream;
  if (!st || !cur || !up || !repo.refs.some(r => r.kind === 'remote' && r.name === up)) {
    app.host.notify('warn', app.label(repo) + t('This is for a branch that already exists on the server. Here an ordinary new branch is enough.'), [{ label: t('New Branch…'), run: () => newBranch(app, repo) }]);
    return;
  }
  if (!st.ahead) {
    app.host.notify('info', app.label(repo) + t('{0} has no unpushed commits to move.', cur));
    return;
  }
  const remote = up.slice(0, up.indexOf('/'));
  const facts: Fact[] = [{ kind: 'info', text: tn(st.ahead, '{n} commit moves to the new branch:|{n} commits move to the new branch:'), items: await commitList(repo, `${up}..HEAD`, st.ahead) }];
  if (st.files.length) facts.push({ kind: 'ok', text: t('Your uncommitted changes stay as they are and come with you to the new branch.') });
  const res = await app.preview({
    op: 'moveToNewBranch',
    title: t('Move commits to a new branch'),
    danger: 1,
    intro: t('Your new commits leave **{0}** and go to a new branch; **{0}** returns to the state the server has. This is the usual way to work when the main branch is protected: push the new branch and create a pull request.', cur),
    facts,
    diagram: {
      type: 'graph',
      before: `A B<A C<B D<C | ${cur}@D! ${up}@B`,
      after: `A B<A C<B D<C | ${cur}@B ${up}@B new-branch@D!`,
      note: t('The commits C and D do not change: only the labels move.'),
    },
    fields: [
      { id: 'name', type: 'text', label: t('Branch name'), value: '', placeholder: t('for example: feature/login-page'), check: 'branch', taken: repo.refs.filter(r => r.kind === 'head').map(r => r.name), hint: t('Short, without spaces. A common style: feature/…, bugfix/…') },
      { id: 'push', type: 'checkbox', label: t('Push the new branch and open the pull request page'), value: true, hint: t('The page opens in the browser on the server of this repository. The pull request is created only when you confirm it there.') },
    ],
    variants: {
      field: 'push',
      cases: {
        true: { command: `git checkout -b <name>\ngit branch -f ${cur} ${up}\ngit push -u ${remote} <name>` },
        false: { command: `git checkout -b <name>\ngit branch -f ${cur} ${up}` },
      },
    },
    undo: t('Checkout {0} and merge the new branch into it: the commits are on {0} again.', cur),
    confirm: t('Move Commits'),
    required: true,
  });
  if (!res) return;
  const name = String(res.values.name).trim();
  const pushIt = !!res.values.push;
  let pushed = false;
  const ok = await app.run(t('Moving commits to {0}…', name), repo, async () => {
    await repo.mutate(['checkout', '-b', name]);
    await repo.mutate(['branch', '-f', cur, up]);
    if (pushIt) {
      // A failed push must not hide that the commits are already safe on the new branch.
      try {
        await repo.mutate(['push', '--set-upstream', remote, `${name}:${name}`]);
        pushed = true;
      } catch (e) {
        app.fail(e, repo);
      }
    }
    return true;
  });
  if (!ok) return;
  if (pushed) {
    app.host.notify('info', app.label(repo) + t('The commits are on {0} now and the branch is pushed. Finish the pull request in the browser.', name));
    await createPullRequest(app, repo, name);
  } else {
    app.host.notify('info', app.label(repo) + t('The commits are on {0} now, and {1} is back in step with the server.', name, cur), pushIt ? [] : [{ label: t('Create Pull Request'), run: () => createPullRequest(app, repo, name) }]);
  }
}
