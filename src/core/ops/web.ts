// Operations that open pages of the repository's server: a commit, a branch, a file, a new pull request.
// The server is worked out per repository, so a workspace may mix Azure DevOps, GitHub and others.
import { App } from '../app';
import { Repo } from '../git/repo';
import { t } from '../i18n';
import { WebRepo, branchUrl, commitUrl, fileUrl, parseRemote, pullRequestUrl } from '../weblinks';
import { push } from './sync';

/** Host name → product for self-hosted servers (setting "megagit.servers"). */
export function serverKinds(app: App): Record<string, string> {
  const raw = app.host.setting<Record<string, string> | undefined>('servers');
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw)) out[k.toLowerCase()] = String(v).toLowerCase();
  return out;
}

/** The server of a repository: the given remote, else the remote of the current branch, else origin, else the first one. */
export async function webRepo(app: App, repo: Repo, remote?: string): Promise<WebRepo | undefined> {
  const remotes = await repo.remotes();
  const preferred = remote ?? repo.status?.upstream?.split('/')[0] ?? 'origin';
  const found = remotes.find(r => r.name === preferred) ?? remotes.find(r => r.name === 'origin') ?? remotes[0];
  return found ? parseRemote(found.url, serverKinds(app)) : undefined;
}

/** "pull request" in the words of the server. */
export const requestName = (w: WebRepo | undefined) => (w?.kind === 'gitlab' ? t('Merge Request') : t('Pull Request'));

async function need(app: App, repo: Repo, remote?: string): Promise<WebRepo | undefined> {
  const w = await webRepo(app, repo, remote);
  if (w) return w;
  const none = !(await repo.remotes()).length;
  app.host.notify(
    'warn',
    app.label(repo) + (none ? t('This repository is not connected to a server yet, so there is nothing to open.') : t('The address of the server is not a web address MegaGit understands (a local folder, for example).')),
    none ? [{ label: t('How to connect a server'), run: () => app.host.showGuide('remote') }] : [],
  );
  return undefined;
}

/** Is the commit on the server (in any remote branch)? Otherwise its page does not exist yet. */
async function isPushed(repo: Repo, hash: string): Promise<boolean> {
  const r = await repo.read(['for-each-ref', '--count=1', '--contains', hash, '--format=%(refname)', 'refs/remotes'], { ok: [1, 128], quiet: true });
  return !!r.stdout.trim();
}

function deliver(app: App, url: string, copy: boolean): void {
  if (copy) app.host.copy(url);
  else app.host.openExternal(url);
}

const pushAction = (app: App, repo: Repo) => ({ label: t('Push…'), run: () => push(app, [repo]) });

export async function openCommitOnServer(app: App, repo: Repo, hash: string, copy = false): Promise<void> {
  const w = await need(app, repo);
  if (!w) return;
  if (!(await isPushed(repo, hash))) {
    app.host.notify('warn', app.label(repo) + t('This commit is only on your computer, so the server has no page for it yet. Push it first.'), [pushAction(app, repo)]);
    return;
  }
  deliver(app, commitUrl(w, hash), copy);
}

/** The branch on the server that corresponds to a local or remote-tracking branch. */
function remoteBranch(repo: Repo, name: string): { remote: string; branch: string } | undefined {
  const ref = repo.findRef(name);
  const full = ref?.kind === 'remote' ? name : ref?.upstream && !ref.gone && repo.refs.some(r => r.kind === 'remote' && r.name === ref.upstream) ? ref.upstream : undefined;
  if (!full) return undefined;
  const slash = full.indexOf('/');
  return { remote: full.slice(0, slash), branch: full.slice(slash + 1) };
}

async function needPublished(app: App, repo: Repo, name: string): Promise<{ w: WebRepo; branch: string } | undefined> {
  const rb = remoteBranch(repo, name);
  if (!rb) {
    const w = await need(app, repo);
    if (w) app.host.notify('warn', app.label(repo) + t('The branch {0} is not on the server yet. Push it first.', name), repo.status?.head === name ? [pushAction(app, repo)] : []);
    return undefined;
  }
  const w = await need(app, repo, rb.remote);
  return w ? { w, branch: rb.branch } : undefined;
}

export async function openBranchOnServer(app: App, repo: Repo, name: string): Promise<void> {
  const p = await needPublished(app, repo, name);
  if (p) app.host.openExternal(branchUrl(p.w, p.branch));
}

/** Opens the server page that creates a pull request for the branch (the current one by default). */
export async function createPullRequest(app: App, repo: Repo, name?: string): Promise<void> {
  const branch = name ?? repo.status?.head;
  if (!branch) {
    app.host.notify('warn', app.label(repo) + t('You are not on a branch, so there is nothing to make a pull request from.'));
    return;
  }
  const p = await needPublished(app, repo, branch);
  if (!p) return;
  const ref = repo.findRef(branch);
  if (ref?.kind === 'head' && ref.ahead) {
    app.host.notify('info', app.label(repo) + t('Some commits of {0} are not pushed yet: the pull request will not contain them until you push.', branch), [pushAction(app, repo)]);
  }
  app.host.openExternal(pullRequestUrl(p.w, p.branch));
}

/** A file (with optional lines) as it is in the last commit the server has. Lines are those of the committed version. */
export async function openFileOnServer(app: App, repo: Repo, relPath: string, lines?: [number, number], copy = false): Promise<void> {
  const w = await need(app, repo);
  if (!w) return;
  const head = await repo.resolve('HEAD');
  const tracked = head ? await repo.read(['cat-file', '-e', `HEAD:${relPath}`], { ok: [1, 128], quiet: true }) : undefined;
  if (!head || !tracked || tracked.code !== 0) {
    app.host.notify('warn', t('This file is not committed yet, so the server does not have it.'));
    return;
  }
  // A link to a commit keeps pointing at the same lines after the branch moves on.
  let base: string | undefined = head;
  if (!(await isPushed(repo, head))) {
    const up = repo.status?.upstream;
    base = up ? await repo.resolve(up) : undefined;
    const there = base ? await repo.read(['cat-file', '-e', `${base}:${relPath}`], { ok: [1, 128], quiet: true }) : undefined;
    if (!base || there?.code !== 0) {
      app.host.notify('warn', app.label(repo) + t('The server does not have this file yet. Push first.'), [pushAction(app, repo)]);
      return;
    }
  }
  deliver(app, fileUrl(w, base, relPath, lines), copy);
}

/** Servers of all repositories, for menus ("Open on Azure DevOps") and links in commit messages. */
export async function allServers(app: App): Promise<Record<number, WebRepo>> {
  const out: Record<number, WebRepo> = {};
  await Promise.all(
    app.repos.repos.map(async r => {
      const w = await webRepo(app, r).catch(() => undefined);
      if (w) out[r.id] = w;
    }),
  );
  return out;
}
