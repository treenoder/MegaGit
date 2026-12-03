// Web pages of a repository on its server: GitHub, GitLab, Bitbucket, Azure DevOps, Gitea…
// Pure functions without git or IDE access (also used inside the webviews).
// Every repository has its own server: in one workspace the root may live in Azure DevOps and a nested one on GitHub.

export type ServerKind = 'github' | 'gitlab' | 'bitbucket' | 'azure' | 'gitea';

export interface WebRepo {
  kind: ServerKind;
  /** Product name for messages: "GitHub", "Azure DevOps"… */
  name: string;
  /** Address of the repository page, without a trailing slash. */
  base: string;
  host: string;
}

export const SERVER_NAMES: Record<ServerKind, string> = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', azure: 'Azure DevOps', gitea: 'Gitea' };

const isAzureHost = (host: string) => host === 'dev.azure.com' || host === 'ssh.dev.azure.com' || host.endsWith('.visualstudio.com');

/**
 * Azure DevOps addresses come in many shapes:
 *   https://dev.azure.com/org/project/_git/repo          https://org@dev.azure.com/org/project/_git/repo
 *   https://org.visualstudio.com/[DefaultCollection/]project/_git/repo
 *   git@ssh.dev.azure.com:v3/org/project/repo            org@vs-ssh.visualstudio.com:v3/org/project/repo
 *   ssh://org@vs-ssh.visualstudio.com:22/[DefaultCollection/]project/_ssh/repo
 *   https://tfs.company.com[:8080]/tfs/Collection/project/_git/repo   (Azure DevOps Server, on-premises)
 * Returns the web address, '' when the address is Azure but malformed, undefined when it is not Azure at all.
 */
function azureBase(origin: string, host: string, user: string, path: string): string | undefined {
  const v3 = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (v3 && (host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com')) return `https://dev.azure.com/${v3[1]}/${v3[2]}/_git/${v3[3]}`;
  const m = /^(.*?)\/?_(git|ssh)\/(?:_(?:optimized|full)\/)?([^/]+)$/.exec(path);
  if (!m) return isAzureHost(host) ? '' : undefined;
  const [, before, , repo] = m;
  if (host === 'vs-ssh.visualstudio.com') {
    const project = before.replace(/^DefaultCollection\/?/i, '');
    return user ? `https://dev.azure.com/${user}${project ? '/' + project : ''}/_git/${repo}` : '';
  }
  if (host === 'ssh.dev.azure.com') return '';
  return `${origin}${before ? '/' + before : ''}/_git/${repo}`;
}

/**
 * Understands https, ssh and scp-like remote addresses. Returns undefined for local folders and unknown shapes.
 * `kinds` maps host names of self-hosted servers to their product (setting "megagit.servers").
 */
export function parseRemote(url: string, kinds: Record<string, string> = {}): WebRepo | undefined {
  const u = url.trim();
  let origin: string;
  let host: string;
  let user: string;
  let path: string;
  let m = /^(https?|ssh|git):\/\/(?:([^@/]+)@)?([^/:]+)(:\d+)?\/(.+)$/i.exec(u);
  if (m) {
    host = m[3].toLowerCase();
    user = m[2] ?? '';
    path = m[5];
    // The web port is known only when the address itself is a web address.
    origin = /^http/i.test(m[1]) ? `${m[1].toLowerCase()}://${host}${m[4] ?? ''}` : `https://${host}`;
  } else if ((m = /^(?:([^@/\s]+)@)?([^/:\s]+):(?!\/)(.+)$/.exec(u)) && m[2].length > 1) {
    // git@host:owner/repo (a single letter before the colon is a Windows drive: C:/folder)
    host = m[2].toLowerCase();
    user = m[1] ?? '';
    path = m[3];
    if (host === 'vs-ssh.visualstudio.com') path = path.replace(/^\d+\//, ''); // "host:22/project/_ssh/repo"
    origin = `https://${host}`;
  } else return undefined;
  path = path.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '').replace(/ /g, '%20');
  user = user.split(':')[0];
  const make = (kind: ServerKind, base: string): WebRepo => ({ kind, name: SERVER_NAMES[kind], base, host });
  const forced = kinds[host] as ServerKind | undefined;
  const azure = azureBase(origin, host, user, path);
  if (azure !== undefined && (!forced || forced === 'azure')) return azure ? make('azure', azure) : undefined;
  if (!path.includes('/')) return undefined;
  const base = `${origin}/${path}`;
  if (forced && forced in SERVER_NAMES) return make(forced, base);
  if (host === 'bitbucket.org') return make('bitbucket', base);
  if (host.includes('gitlab')) return make('gitlab', base);
  if (host.includes('gitea') || host.includes('forgejo') || host === 'codeberg.org') return make('gitea', base);
  // github.com, GitHub Enterprise and unknown servers: most of them understand GitHub-style addresses.
  return make('github', base);
}

const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');

export function commitUrl(w: WebRepo, hash: string): string {
  if (w.kind === 'gitlab') return `${w.base}/-/commit/${hash}`;
  if (w.kind === 'bitbucket') return `${w.base}/commits/${hash}`;
  return `${w.base}/commit/${hash}`;
}

export function branchUrl(w: WebRepo, branch: string): string {
  switch (w.kind) {
    case 'gitlab': return `${w.base}/-/tree/${enc(branch)}`;
    case 'bitbucket': return `${w.base}/branch/${enc(branch)}`;
    case 'azure': return `${w.base}?version=GB${encodeURIComponent(branch)}`;
    case 'gitea': return `${w.base}/src/branch/${enc(branch)}`;
    default: return `${w.base}/tree/${enc(branch)}`;
  }
}

/** A file as it is in a commit; `lines` (1-based, inclusive) are highlighted. */
export function fileUrl(w: WebRepo, hash: string, path: string, lines?: [number, number]): string {
  const [a, b] = lines ?? [0, 0];
  const one = a === b;
  switch (w.kind) {
    case 'gitlab': return `${w.base}/-/blob/${hash}/${enc(path)}` + (a ? `#L${a}` + (one ? '' : `-${b}`) : '');
    case 'bitbucket': return `${w.base}/src/${hash}/${enc(path)}` + (a ? `#lines-${a}` + (one ? '' : `:${b}`) : '');
    case 'azure': return `${w.base}?path=${encodeURIComponent('/' + path)}&version=GC${hash}` + (a ? `&line=${a}&lineEnd=${b + 1}&lineStartColumn=1&lineEndColumn=1&lineStyle=plain` : '') + '&_a=contents';
    case 'gitea': return `${w.base}/src/commit/${hash}/${enc(path)}` + (a ? `#L${a}` + (one ? '' : `-L${b}`) : '');
    default: return `${w.base}/blob/${hash}/${enc(path)}` + (a ? `#L${a}` + (one ? '' : `-L${b}`) : '');
  }
}

/** The page where a pull / merge request for the branch is created. */
export function pullRequestUrl(w: WebRepo, branch: string): string {
  switch (w.kind) {
    case 'gitlab': return `${w.base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`;
    case 'bitbucket': return `${w.base}/pull-requests/new?source=${encodeURIComponent(branch)}`;
    case 'azure': return `${w.base}/pullrequestcreate?sourceRef=${encodeURIComponent(branch)}`;
    case 'gitea': return `${w.base}/compare/${enc(branch)}`;
    default: return `${w.base}/pull/new/${enc(branch)}`;
  }
}

export interface TextLink {
  start: number;
  end: number;
  url: string;
}

/**
 * Numbers in a commit message that the server turns into links:
 * "#12" is an issue or pull request (a work item in Azure DevOps), "!12" a GitLab merge request, "Merged PR 12" an Azure pull request.
 */
export function messageLinks(w: WebRepo, text: string): TextLink[] {
  const out: TextLink[] = [];
  const add = (re: RegExp, url: (n: string) => string) => {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (!out.some(l => start < l.end && end > l.start)) out.push({ start, end, url: url(m[1]) });
    }
  };
  // "#12" that is not a part of a word, an address or an HTML entity.
  const HASH = /(?<![\w&/])#(\d+)\b/g;
  const BANG = /(?<![\w&/])!(\d+)\b/g;
  switch (w.kind) {
    case 'azure': {
      const project = w.base.split('/_git/')[0];
      add(/\b(?:PR|pull request) !?(\d+)\b/gi, n => `${w.base}/pullrequest/${n}`);
      add(BANG, n => `${w.base}/pullrequest/${n}`);
      add(HASH, n => `${project}/_workitems/edit/${n}`);
      break;
    }
    case 'gitlab':
      add(BANG, n => `${w.base}/-/merge_requests/${n}`);
      add(HASH, n => `${w.base}/-/issues/${n}`);
      break;
    case 'bitbucket':
      add(/\bpull request #(\d+)\b/gi, n => `${w.base}/pull-requests/${n}`);
      break;
    default:
      add(HASH, n => `${w.base}/issues/${n}`);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Should a "Create Pull Request" button be offered after pushing this branch? Not for main branches. */
export function worthPullRequest(branch: string): boolean {
  return !/^(main|master|develop|development|dev|trunk|release\/.*)$/.test(branch);
}

/**
 * Advice for Git's "Username for 'https://host'" / "Password for …" questions: what exactly to type for this server.
 * Returns the product and whether a password (token) is being asked.
 */
export function signInServer(prompt: string, kinds: Record<string, string> = {}): { kind: ServerKind | 'other'; host: string; secret: boolean } | undefined {
  const m = /(Username|Password) for '([^']+)'/i.exec(prompt);
  if (!m) return undefined;
  const host = (/^[a-z]+:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(m[2])?.[1] ?? '').toLowerCase();
  if (!host) return undefined;
  const forced = kinds[host] as ServerKind | undefined;
  const kind: ServerKind | 'other' = forced && forced in SERVER_NAMES ? forced
    : isAzureHost(host) ? 'azure'
    : host === 'github.com' ? 'github'
    : host.includes('gitlab') ? 'gitlab'
    : host === 'bitbucket.org' ? 'bitbucket'
    : 'other';
  return { kind, host, secret: /^password$/i.test(m[1]) };
}
