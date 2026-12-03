import { App, isKind } from '../app';
import { Repo } from '../git/repo';
import { t, tn } from '../i18n';
import { headName, shortHash } from './branch';
import { setIdentity } from './misc';
import { push } from './sync';

export interface CommitRequest {
  message: string;
  amend: boolean;
  push: boolean;
  noVerify?: boolean;
  signoff?: boolean;
}

const stagedFiles = (r: Repo) => r.status?.files.filter(f => f.kind === 'tracked' && f.x !== '.') ?? [];

export function rememberMessage(app: App, message: string): void {
  if (app.sandbox) return; // practice commits of the tutorial are not worth remembering
  const prev = app.host.getState<string[]>('messages', []);
  app.host.setState('messages', [message, ...prev.filter(m => m !== message)].slice(0, 25));
}

/** Commits the ticked files in every repository that has some. Returns true when something was committed. */
export async function commit(app: App, req: CommitRequest): Promise<boolean> {
  const message = req.message.trim();
  const all = app.repos.repos;
  // Git is asked again about the repositories this commit is likely to take from (something is ticked, a merge is
  // being finished); with nothing ticked anywhere, about all of them. In a project of thirty repositories the rest
  // are kept up to date by the file watchers and would only make the commit wait.
  const likely = all.filter(r => stagedFiles(r).length > 0 || (r.status?.state ?? 'none') !== 'none');
  await Promise.all((likely.length ? likely : all).map(r => app.repos.refreshNow(r, false)));

  let targets = all.filter(r => stagedFiles(r).length > 0);
  const blocked = targets.concat(all.filter(r => r.status?.state === 'merge')).find(r => r.status?.files.some(f => f.kind === 'conflict'));
  if (blocked) {
    app.host.notify('warn', app.label(blocked) + t('Some files still have conflicts. Resolve them first (see the "Conflicts" group).'), [{ label: t('How to resolve conflicts'), run: () => app.host.showGuide('conflicts') }]);
    return false;
  }
  if (!message && !req.amend) {
    app.host.notify('warn', t('Write a commit message first: one short line saying what you changed and why. Example: "Fix crash when the cart is empty".'));
    return false;
  }

  if (!targets.length) {
    // A finished merge with nothing left to stage is still committable.
    const merging = all.filter(r => r.status?.state === 'merge');
    if (merging.length) targets = merging;
  }
  if (!targets.length) {
    if (req.amend) {
      const repo = await app.pickRepo(t('Amend the last commit of which repository?'));
      if (!repo) return false;
      targets = [repo];
    } else {
      const changed = all.map(r => ({ r, files: r.status?.files ?? [] })).filter(x => x.files.length);
      const total = changed.reduce((n, x) => n + x.files.length, 0);
      if (!total) {
        app.host.notify('info', t('Nothing to commit: no files were changed since the last commit.'));
        return false;
      }
      const yes = await app.host.confirm(
        t('No files are ticked'),
        tn(total, 'A commit contains only ticked files. Tick and commit the {n} changed file?|A commit contains only ticked files. Tick and commit all {n} changed files?') +
          (changed.length > 1 ? '\n\n' + changed.map(x => `${x.r.name}: ${x.files.length}`).join('\n') : ''),
        t('Commit All'),
      );
      if (!yes) return false;
      for (const x of changed) await x.r.stage(x.files.map(f => f.path));
      await Promise.all(changed.map(x => app.repos.refreshNow(x.r, false)));
      targets = changed.map(x => x.r);
    }
  }

  const done: { repo: Repo; prev?: string; files: number }[] = [];
  let failed = false;
  await app.host.progress(t('Committing…'), async () => {
    for (const repo of targets) {
      const args = ['commit'];
      const files = stagedFiles(repo).length;
      if (req.amend) args.push('--amend');
      if (req.amend && !files) args.push('--only');
      if (req.noVerify) args.push('--no-verify');
      if (req.signoff) args.push('--signoff');
      if (message) args.push('-F', '-');
      else args.push('--no-edit');
      const prev = repo.status?.oid ?? undefined;
      const attempt = () => repo.mutate(args, { input: message });
      try {
        try {
          await attempt();
        } catch (e) {
          if (!isKind(e, 'identity')) throw e;
          if (!(await setIdentity(app, repo))) throw e;
          await attempt();
        }
        done.push({ repo, prev, files });
      } catch (e) {
        failed = true;
        app.fail(e, repo);
      }
      await app.repos.refreshNow(repo, true);
    }
  });
  if (!done.length) return false;
  if (message) rememberMessage(app, message);

  const first = done[0];
  const text =
    done.length === 1
      ? app.label(first.repo) + (req.amend
          ? t('Last commit amended ({0}).', shortHash(first.repo.status?.oid ?? ''))
          : tn(first.files, 'Committed {n} file to {0}. The commit is saved on this computer.|Committed {n} files to {0}. The commit is saved on this computer.', headName(first.repo)))
      : t('Committed in {0} repositories: {1}.', done.length, done.map(d => d.repo.name).join(', '));
  const actions = [];
  if (!req.push && !failed) actions.push({ label: t('Push…'), run: () => push(app, done.map(d => d.repo)) });
  if (done.length === 1 && first.prev && !req.amend) {
    actions.push({
      label: t('Undo'),
      run: async () => {
        const ok = await app.run(t('Undoing commit…'), first.repo, async () => {
          await first.repo.mutate(['reset', '--soft', first.prev!]);
          return true;
        });
        if (ok) app.onMessage.fire(message);
      },
    });
  }
  app.host.notify('info', text, actions);
  if (req.push && !failed) await push(app, done.map(d => d.repo));
  return true;
}
