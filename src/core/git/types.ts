// Plain data types shared between the extension host and the webviews.

export interface RepoInfo {
  id: number;
  /** Absolute path, forward slashes. */
  root: string;
  /** Short display name (folder name). */
  name: string;
  /** Path relative to the workspace folder ('' for the workspace root itself). */
  rel: string;
  kind: 'root' | 'nested' | 'submodule';
  /** Index into the repo color palette. */
  color: number;
}

export interface FileChange {
  path: string;
  /** Original path for renames/copies. */
  orig?: string;
  /** Index (staged) status letter, '.' when unchanged. */
  x: string;
  /** Working tree status letter, '.' when unchanged. */
  y: string;
  kind: 'tracked' | 'untracked' | 'conflict';
}

export type OpState = 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';

export interface StateInfo {
  step?: number;
  total?: number;
  /** Human name of "our" side of a conflict (what stays as the base). */
  ours?: string;
  /** Human name of "their" side (what is being applied). */
  theirs?: string;
}

export interface RepoStatus {
  /** Current branch name, null when detached or unborn. */
  head: string | null;
  oid: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileChange[];
  /** Number of entries cut off because the list was too long. */
  truncated: number;
  state: OpState;
  stateInfo: StateInfo;
  stashes: number;
}

export interface Ref {
  /** Short name: main, origin/main, v1.0 */
  name: string;
  full: string;
  kind: 'head' | 'remote' | 'tag' | 'stash';
  hash: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  gone?: boolean;
  current?: boolean;
}

/** [hash, parents (space separated), author, email, authorTime, commitTime, subject, repoId] */
export type CommitRow = [string, string, string, string, number, number, string, number];

export interface CommitFile {
  path: string;
  orig?: string;
  status: string;
  add?: number;
  del?: number;
}

export interface CommitDetails {
  repo: number;
  hash: string;
  parents: string[];
  author: string;
  email: string;
  authorTime: number;
  committer: string;
  committerEmail: string;
  commitTime: number;
  subject: string;
  body: string;
  files: CommitFile[];
}

export interface Stash {
  index: number;
  hash: string;
  message: string;
  time: number;
}

export interface LogFilter {
  /** Revisions to show; empty = all branches, remotes and tags. */
  refs?: string[];
  text?: string;
  author?: string;
  /** Days back from now. */
  days?: number;
  /** File or folder path (absolute); only commits touching it are shown. */
  path?: string;
  /** Repositories to include (ids); empty = all. */
  repos?: number[];
  /** Only commits that added or removed this text in the files. */
  code?: string;
  /** With `path`: history of these lines only (1-based, inclusive, as in the last commit). */
  lines?: [number, number];
}

export interface ReflogEntry {
  hash: string;
  selector: string;
  message: string;
  time: number;
  subject: string;
}

export interface Remote {
  name: string;
  url: string;
}
