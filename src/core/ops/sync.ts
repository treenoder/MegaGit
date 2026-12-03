import { App, explain } from '../app';
import { GitError } from '../git/exec';
import { predictConflicts } from '../git/predict';
import { Repo } from '../git/repo';
import { Fact, NotifyAction } from '../host';
import { t, tn } from '../i18n';
import { checkout, commitList, dirtyCount, headName, moveToNewBranch } from './branch';
import { opInfo } from './catalog';
import { worthPullRequest } from '../weblinks';
import { createPullRequest, requestName, webRepo } from './web';

export async function fetch(app: App, repos: Repo[] = app.repos.repos, silent = false): Promise<void> {
  if (!repos.length) return;
  const failed: string[] = [];
  let firstError: unknown;
  await app.host.progress(t('Fetching…'), async () => {
    await Promise.all(
      repos.map(async r => {
        if (!(await r.remotes()).length) return;
        try {
          await r.mutate(['fetch', '--all', '--prune']);
        } catch (e) {
          failed.push(r.name);
          firstError ??= e;
        }
        await app.repos.refreshNow(r, true);
      }),
    );
  });
  if (failed.length) {
    if (!silent) app.host.notify('error', t('Fetch failed for: {0}.', failed.join(', ')) + ' ' + explain(firstError).text, [], firstError instanceof GitError ? firstError.output : undefined);
    return;
  }
  if (silent) return;
  const behind = repos.filter(r => (r.status?.behind ?? 0) > 0);
  if (behind.length) {
    const parts = behind.map(r => (app.multi ? `${r.name}: ` : '') + tn(r.status!.behind, '{n} new commit|{n} new commits'));
    app.host.notify('info', t('Fetched. The server has news: {0}. Your files are unchanged — press Update to bring the commits in.', parts.join('; ')), [{ label: t('Update Now'), run: () => update(app, behind) }]);
  } else {
    app.host.notify('info', t('Fetched. You already have everything from the server.'));
  }
}

/** "Update Project": downloads new commits and integrates them into the current branch of every repository. */
export async function update(app: App, repos: Repo[] = app.repos.repos): Promise<void> {
  if (!repos.length) return;
  let method = app.host.setting<string>('updateMethod') || 'ask';
  if (method === 'ask') {
    const merge = opInfo('updateMerge', { cur: headName(repos[0]) });
    const rb = opInfo('updateRebase', { cur: headName(repos[0]) });
    const res = await app.host.dialog({
      op: 'update',
      title: t('Update project'),
      danger: 0,
      intro: t('Downloads new commits from the server and brings them into your current branch. If you have commits that are not pushed yet, there are two ways to combine them with the server\'s commits:'),
      fields: [
        {
          id: 'method',
          type: 'radio',
          label: t('If both you and the server have new commits'),
          value: 'merge',
          options: [
            { value: 'merge', label: t('Merge (safe default)'), hint: merge.what },
            { value: 'rebase', label: t('Rebase (linear history)'), hint: rb.what },
          ],
        },
        // The tutorial sandbox must not change the user's settings.
        ...(app.sandbox ? [] : [{ id: 'remember', type: 'checkbox' as const, label: t('Remember my choice and do not ask again'), value: true, hint: t('You can change it later: Settings → MegaGit → Update Method.') }]),
      ],
      variants: { field: 'method', cases: { merge: { diagram: merge.diagram, command: 'git fetch\ngit merge origin/<branch>' }, rebase: { diagram: rb.diagram, command: 'git fetch\ngit rebase origin/<branch>' } } },
      facts: [{ kind: 'ok', text: t('Uncommitted changes are put aside automatically and returned afterwards.') }, ...(await updateForecast(app, repos))],
      undo: merge.undo,
      confirm: t('Update'),
      required: true,
    });
    if (!res) return;
    method = String(res.values.method);
    if (res.values.remember) app.host.setSetting('updateMethod', method);
  }
  interface Outcome { repo: Repo; got: number; prev?: string; note?: string; error?: unknown }
  const outcomes: Outcome[] = [];
  await app.host.progress(t('Updating…'), async () => {
    await Promise.all(
      repos.map(async repo => {
        const out: Outcome = { repo, got: 0 };
        outcomes.push(out);
        try {
          if (!(await repo.remotes()).length) {
            out.note = t('no server configured');
            return;
          }
          await repo.mutate(['fetch', '--all', '--prune']);
          const st = await repo.loadStatus();
          if (st.state !== 'none') {
            out.note = t('skipped: an operation is in progress');
            return;
          }
          if (!st.head || !st.upstream) {
            out.note = st.head ? t('branch is not connected to the server') : t('not on a branch');
            return;
          }
          if (st.behind === 0) return;
          out.prev = st.oid ?? undefined;
          if (method === 'rebase') await repo.mutate(['rebase', '--autostash', '@{u}']);
          else await repo.mutate(['merge', '--no-edit', '--autostash', '@{u}']);
          out.got = st.behind;
        } catch (e) {
          out.error = e;
        } finally {
          await app.repos.refreshNow(repo, true);
        }
      }),
    );
  });
  outcomes.sort((a, b) => a.repo.id - b.repo.id);
  const errors = outcomes.filter(o => o.error);
  for (const o of errors) app.fail(o.error, o.repo);
  const updated = outcomes.filter(o => o.got > 0);
  if (updated.length === 1 && outcomes.length === 1) {
    const o = updated[0];
    app.done(o.repo, tn(o.got, 'Updated: {n} new commit received.|Updated: {n} new commits received.'), o.prev, [{ label: t('Show in Log'), run: () => app.host.showLog() }]);
  } else if (updated.length) {
    app.host.notify('info', t('Updated. New commits: {0}.', updated.map(o => `${o.repo.name} — ${o.got}`).join(', ')), [{ label: t('Show in Log'), run: () => app.host.showLog() }]);
  } else if (!errors.length) {
    const notes = outcomes.filter(o => o.note).map(o => `${o.repo.name}: ${o.note}`);
    app.host.notify('info', t('Everything is up to date.') + (notes.length ? ' (' + notes.join('; ') + ')' : ''));
  }
}

/** The server an upstream belongs to: the longest server name it starts with (a name may itself contain a slash). */
function serverOf(upstream: string | null | undefined, remotes: { name: string }[]): string | undefined {
  if (!upstream) return undefined;
  return remotes
    .map(r => r.name)
    .filter(n => upstream.startsWith(n + '/'))
    .sort((a, b) => b.length - a.length)[0];
}

type BranchUpdate =
  | { kind: 'ok'; got: number }
  | { kind: 'same'; ahead: number }
  | { kind: 'diverged'; ahead: number; behind: number }
  | { kind: 'gone' }
  | { kind: 'elsewhere'; path: string };

/**
 * "Update" for a branch that is not checked out: downloads its commits from the server and moves the branch
 * forward to them. The current branch and the files are not touched, so it works with uncommitted changes too.
 */
export async function updateBranch(app: App, repo: Repo, name: string): Promise<void> {
  const ref = repo.refs.find(r => r.kind === 'head' && r.name === name);
  if (!ref) return;
  if (ref.current) return update(app, [repo]);
  const cur = headName(repo);
  const upstream = ref.upstream;
  const server = serverOf(upstream, await repo.remotes());
  if (!upstream || !server) {
    app.host.notify('warn', app.label(repo) + t('The branch {0} is not connected to a branch on the server, so there is nowhere to update it from. Push it first.', name));
    return;
  }
  const target = upstream.slice(server.length + 1);
  const info = opInfo('updateBranch', { cur, other: name });
  const res = await app.preview({
    op: 'updateBranch',
    title: t('Update {0}', name),
    danger: 0,
    intro: info.what,
    facts: [
      { kind: 'ok', text: t('You stay on `{0}`. Your files and uncommitted changes are not touched.', cur) },
      { kind: 'info', text: t('It works while `{0}` has no commits of its own that the server lacks. Otherwise the two lines of work have to be joined, and that needs the branch checked out — you will be told.', name) },
    ],
    diagram: info.diagram,
    command: `git fetch ${server} ${target}\ngit fetch . ${upstream}:${name}`,
    undo: info.undo,
    confirm: t('Update'),
  });
  if (!res) return;
  const prev = ref.hash;
  const out = await app.run(t('Updating {0}…', name), repo, async (): Promise<BranchUpdate> => {
    try {
      await repo.mutate(['fetch', server, target]);
    } catch (e) {
      if (e instanceof GitError && /couldn't find remote ref/i.test(e.output)) return { kind: 'gone' };
      throw e;
    }
    const [ahead, behind] = await repo.aheadBehind(`refs/heads/${name}`, `refs/remotes/${upstream}`);
    if (!behind) return { kind: 'same', ahead };
    if (ahead) return { kind: 'diverged', ahead, behind };
    try {
      // Git moves the branch only forward, and refuses when it is checked out in another folder of the repository.
      await repo.mutate(['fetch', '.', `refs/remotes/${upstream}:refs/heads/${name}`]);
    } catch (e) {
      const m = e instanceof GitError ? /checked out at '([^']+)'/i.exec(e.output) : null;
      if (m) return { kind: 'elsewhere', path: m[1] };
      throw e;
    }
    return { kind: 'ok', got: behind };
  });
  if (!out) return;
  const label = app.label(repo);
  const showInLog: NotifyAction = { label: t('Show in Log'), run: () => app.host.showLog({ refs: [name], repos: [repo.id] }) };
  switch (out.kind) {
    case 'gone':
      app.host.notify('warn', label + t('The branch {0} no longer exists on the server (it was deleted there, usually after being merged), so there is nothing to update it from.', name));
      return;
    case 'same':
      app.host.notify('info', label + (out.ahead ? tn(out.ahead, '{0} already has everything from the server. It has {n} commit of its own that is not pushed yet.|{0} already has everything from the server. It has {n} commits of its own that are not pushed yet.', name) : t('{0} is up to date: the server has nothing new for it.', name)));
      return;
    case 'diverged':
      app.host.notify(
        'warn',
        label + t('{0} cannot be updated from here: it has commits of its own ({1}) and the server has new ones ({2}). They have to be joined by a merge or rebase, which needs the branch checked out.', name, out.ahead, out.behind),
        [
          {
            label: t('Checkout and Update'),
            run: async () => {
              if (await checkout(app, repo, name)) await update(app, [repo]);
            },
          },
          showInLog,
        ],
      );
      return;
    case 'elsewhere': {
      const folder = out.path;
      app.host.notify('info', label + t('The branch {0} is open in another folder of this repository ({1}), so it cannot be moved from here. Open that folder and press Update there.', name, folder), [{ label: t('Open in a New Window'), run: () => app.host.openFolder(folder, true) }]);
      return;
    }
    case 'ok':
      app.host.notify('info', label + tn(out.got, '{0} is updated: {n} new commit received. You are still on {1}.|{0} is updated: {n} new commits received. You are still on {1}.', name, cur), [
        showInLog,
        {
          label: t('Undo'),
          run: async () => {
            const ok = await app.run(t('Undoing…'), repo, async () => {
              // The branch may have been checked out since then: move it together with the files in that case.
              await repo.mutate(repo.status?.head === name ? ['reset', '--keep', prev] : ['update-ref', '-m', 'undo update', `refs/heads/${name}`, prev]);
              return true;
            });
            if (ok) app.host.notify('info', label + t('Undone: the branch is back where it was.'));
          },
        },
      ]);
  }
}

/** For the Update dialog: do your unpushed commits collide with what the server had at the last fetch? */
async function updateForecast(app: App, repos: Repo[]): Promise<Fact[]> {
  const facts: Fact[] = [];
  for (const repo of repos) {
    const st = repo.status;
    if (!st?.upstream || !st.ahead || !st.behind || st.state !== 'none') continue;
    const files = await predictConflicts(repo, 'HEAD', st.upstream);
    if (!files?.length) continue;
    facts.push({
      kind: 'warn',
      text: app.label(repo) + tn(files.length, 'Your commits and the commits on the server changed the same lines in {n} file. Update will stop and ask you to resolve the conflict; nothing is lost.|Your commits and the commits on the server changed the same lines in {n} files. Update will stop and ask you to resolve the conflicts; nothing is lost.'),
      items: files.slice(0, 8),
    });
  }
  return facts;
}

interface PushPlan {
  repo: Repo;
  branch: string;
  remote: string;
  /** Remote branch name. */
  target: string;
  setUpstream: boolean;
  ahead: number;
  behind: number;
  subjects: string[];
}

async function planPush(repo: Repo): Promise<PushPlan | string> {
  const st = repo.status ?? (await repo.loadStatus());
  if (!st.head) return t('not on a branch');
  const remotes = await repo.remotes();
  if (!remotes.length) return t('no server configured');
  // An upstream that is a local branch ("main", set by `git branch --track`) has none: push as a branch without an upstream.
  const upstream = st.upstream;
  const server = serverOf(upstream, remotes);
  if (upstream && server) {
    const exists = repo.refs.some(r => r.kind === 'remote' && r.name === upstream);
    const range = exists ? `${upstream}..HEAD` : 'HEAD --not --remotes';
    const ahead = exists ? st.ahead : await repo.count('HEAD --not --remotes');
    return { repo, branch: st.head, remote: server, target: upstream.slice(server.length + 1), setUpstream: !exists, ahead, behind: exists ? st.behind : 0, subjects: await listRange(repo, range, ahead) };
  }
  const remote = remotes.find(r => r.name === 'origin')?.name ?? remotes[0].name;
  const res = await repo.read(['rev-list', '--count', 'HEAD', '--not', '--remotes=' + remote], { ok: [128] });
  const ahead = res.code === 0 ? +res.stdout.trim() : 0;
  const subj = await repo.read(['log', '--format=%h %s', '-n6', 'HEAD', '--not', '--remotes=' + remote], { ok: [128] });
  const subjects = subj.stdout.split('\n').filter(Boolean);
  return { repo, branch: st.head, remote, target: st.head, setUpstream: true, ahead, behind: 0, subjects: ahead > subjects.length ? [...subjects, tn(ahead - subjects.length, '…and {n} more|…and {n} more')] : subjects };
}

async function listRange(repo: Repo, range: string, total: number): Promise<string[]> {
  if (range.includes(' ')) {
    const subj = await repo.read(['log', '--format=%h %s', '-n6', ...range.split(' ')], { ok: [128] });
    const items = subj.stdout.split('\n').filter(Boolean);
    return total > items.length ? [...items, tn(total - items.length, '…and {n} more|…and {n} more')] : items;
  }
  return commitList(repo, range, total);
}

export async function push(app: App, repos: Repo[] = app.repos.repos): Promise<void> {
  if (!repos.length) return;
  const plans: PushPlan[] = [];
  const skipped: string[] = [];
  for (const r of repos) {
    const p = await planPush(r);
    if (typeof p === 'string') skipped.push(`${r.name}: ${p}`);
    else plans.push(p);
  }
  const useful = plans.filter(p => p.ahead > 0 || p.setUpstream);
  if (!useful.length) {
    if (plans.length === 0 && skipped.length) {
      app.host.notify('warn', t('Nothing can be pushed: {0}.', skipped.join('; ')), [{ label: t('How to connect a server'), run: () => app.host.showGuide('remote') }]);
    } else {
      app.host.notify('info', t('Nothing to push: the server already has all your commits.'));
    }
    return;
  }
  const info = opInfo('push');
  const facts: Fact[] = [];
  if (useful.some(p => p.behind > 0)) {
    facts.push({ kind: 'warn', text: t('Some branches are behind the server (marked below). Git will reject their push — press Update first, then push.') });
  }
  if (useful.some(p => p.setUpstream)) {
    facts.push({ kind: 'info', text: t('Branches that are not on the server yet will be created there and connected to your local branch.') });
  }
  const res = await app.preview({
    op: 'push',
    title: t('Push commits'),
    danger: 0,
    intro: info.what,
    facts,
    diagram: info.diagram,
    list: {
      title: t('What will be pushed'),
      items: useful.map(p => ({
        id: String(p.repo.id),
        label: (app.multi ? p.repo.name + ':  ' : '') + `${p.branch} → ${p.remote}/${p.target}`,
        desc: p.ahead ? tn(p.ahead, '{n} commit|{n} commits') : t('new branch, no new commits'),
        checked: p.behind === 0,
        sub: p.subjects,
        warn: p.behind ? tn(p.behind, 'behind the server by {n} commit — update first|behind the server by {n} commits — update first') : undefined,
      })),
    },
    fields: [{ id: 'tags', type: 'checkbox', label: t('Push tags too'), value: false, hint: t('Also uploads version tags you created locally.') }],
    command: 'git push <remote> <branch>',
    undo: info.undo,
    confirm: t('Push'),
    required: true,
  });
  if (!res) return;
  const chosen = useful.filter(p => res.checked.includes(String(p.repo.id)));
  if (!chosen.length) return;
  await runPush(app, chosen, !!res.values.tags, false);
}

async function runPush(app: App, plans: PushPlan[], tags: boolean, force: boolean): Promise<void> {
  const results: { plan: PushPlan; error?: unknown }[] = [];
  await app.host.progress(t('Pushing…'), async () => {
    await Promise.all(
      plans.map(async plan => {
        const args = ['push'];
        if (force) args.push('--force-with-lease');
        if (tags) args.push('--follow-tags');
        if (plan.setUpstream) args.push('--set-upstream');
        args.push(plan.remote, `${plan.branch}:${plan.target}`);
        try {
          await plan.repo.mutate(args);
          results.push({ plan });
        } catch (e) {
          results.push({ plan, error: e });
        }
        await app.repos.refreshNow(plan.repo, true);
      }),
    );
  });
  const okList = results.filter(r => !r.error);
  for (const r of results.filter(x => x.error)) {
    const ex = explain(r.error);
    const detail = r.error instanceof GitError ? r.error.output : undefined;
    if (ex.kind === 'protected') {
      app.onActivity.fire('fail:protected');
      app.host.notify('warn', app.label(r.plan.repo) + ex.text, [
        { label: t('Move Commits to a New Branch…'), run: () => moveToNewBranch(app, r.plan.repo) },
        { label: t('Learn more'), run: () => app.host.showGuide('protected') },
      ], detail);
    } else if (ex.kind === 'rejected') {
      app.onActivity.fire('fail:rejected');
      app.host.notify('warn', app.label(r.plan.repo) + ex.text, [
        { label: t('Update and Push Again'), run: async () => { await update(app, [r.plan.repo]); if ((r.plan.repo.status?.behind ?? 0) === 0 && r.plan.repo.status?.state === 'none') await push(app, [r.plan.repo]); } },
        { label: t('Force Push…'), run: () => forcePush(app, r.plan.repo) },
      ], detail);
    } else {
      app.fail(r.error, r.plan.repo);
    }
  }
  if (okList.length) {
    const total = okList.reduce((n, r) => n + r.plan.ahead, 0);
    // Feature branches usually continue with a pull request; every repository has its own server.
    const forPr: { plan: PushPlan; name: string }[] = [];
    if (!force) {
      for (const { plan } of okList) {
        if (!worthPullRequest(plan.target)) continue;
        const w = await webRepo(app, plan.repo, plan.remote).catch(() => undefined);
        if (w) forPr.push({ plan, name: requestName(w) });
      }
    }
    const actions: NotifyAction[] = [];
    if (forPr.length === 1) actions.push({ label: t('Create {0}', forPr[0].name), run: () => createPullRequest(app, forPr[0].plan.repo, forPr[0].plan.branch) });
    else if (forPr.length > 1) actions.push({ label: t('Create Pull Requests ({0})', forPr.length), run: async () => { for (const p of forPr) await createPullRequest(app, p.plan.repo, p.plan.branch); } });
    app.host.notify('info', okList.length === 1
      ? app.label(okList[0].plan.repo) + tn(total, 'Pushed {n} commit to {0}.|Pushed {n} commits to {0}.', `${okList[0].plan.remote}/${okList[0].plan.target}`)
      : tn(total, 'Pushed {n} commit in {0} repositories.|Pushed {n} commits in {0} repositories.', okList.length), actions);
  }
}

export async function forcePush(app: App, repo: Repo): Promise<void> {
  const plan = await planPush(repo);
  if (typeof plan === 'string') {
    app.host.notify('warn', app.label(repo) + t('Cannot push: {0}.', plan));
    return;
  }
  const info = opInfo('forcePush', { cur: plan.branch });
  const facts: Fact[] = [];
  if (plan.behind > 0) {
    facts.push({ kind: 'danger', text: tn(plan.behind, '{n} commit will be REMOVED from the server branch:|{n} commits will be REMOVED from the server branch:'), items: await commitList(repo, `HEAD..${plan.remote}/${plan.target}`, plan.behind) });
  } else {
    facts.push({ kind: 'ok', text: t('The server has no commits that you lack, so nothing will be removed. A normal push would work too.') });
  }
  facts.push({ kind: 'warn', text: t('Never force-push shared branches like main or develop. Teammates who already pulled the old commits will get confusing errors.') });
  const res = await app.preview({
    op: 'forcePush',
    title: t('Force push {0}', plan.branch),
    danger: 2,
    intro: info.what,
    facts,
    diagram: info.diagram,
    command: `git push --force-with-lease ${plan.remote} ${plan.branch}:${plan.target}`,
    undo: info.undo,
    confirm: t('Force Push'),
  });
  if (!res) return;
  await runPush(app, [plan], false, true);
}

/** Uncommitted-changes fact, reused by several dialogs. */
export function dirtyFact(repo: Repo): Fact | undefined {
  const n = dirtyCount(repo);
  return n ? { kind: 'info', text: tn(n, 'You have {n} uncommitted changed file.|You have {n} uncommitted changed files.') } : undefined;
}
