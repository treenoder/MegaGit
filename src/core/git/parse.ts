import { CommitFile, CommitRow, FileChange, Ref } from './types';

export interface ParsedStatus {
  head: string | null;
  oid: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileChange[];
}

/** Parses `git status --porcelain=v2 --branch -z`. */
export function parseStatus(out: string): ParsedStatus {
  const res: ParsedStatus = { head: null, oid: null, detached: false, upstream: null, ahead: 0, behind: 0, files: [] };
  const tokens = out.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const type = tok[0];
    if (type === '#') {
      const sp = tok.indexOf(' ', 2);
      const key = tok.slice(2, sp);
      const val = tok.slice(sp + 1);
      if (key === 'branch.oid') res.oid = val === '(initial)' ? null : val;
      else if (key === 'branch.head') {
        if (val === '(detached)') res.detached = true;
        else res.head = val;
      } else if (key === 'branch.upstream') res.upstream = val;
      else if (key === 'branch.ab') {
        const m = /\+(\d+) -(\d+)/.exec(val);
        if (m) {
          res.ahead = +m[1];
          res.behind = +m[2];
        }
      }
    } else if (type === '1') {
      // 1 XY sub mH mI mW hH hI path
      const path = nthField(tok, 8);
      res.files.push({ path, x: tok[2], y: tok[3], kind: 'tracked' });
    } else if (type === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const path = nthField(tok, 9);
      const orig = tokens[++i];
      res.files.push({ path, orig, x: tok[2], y: tok[3], kind: 'tracked' });
    } else if (type === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const path = nthField(tok, 10);
      res.files.push({ path, x: tok[2], y: tok[3], kind: 'conflict' });
    } else if (type === '?') {
      res.files.push({ path: tok.slice(2), x: '.', y: '?', kind: 'untracked' });
    }
  }
  return res;
}

/** Returns everything after the n-th space-separated field (paths may contain spaces). */
function nthField(s: string, n: number): string {
  let pos = 0;
  for (let i = 0; i < n; i++) pos = s.indexOf(' ', pos) + 1;
  return s.slice(pos);
}

export const REF_FORMAT = '%(refname)%00%(objectname)%00%(*objectname)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)';

/** Parses `git for-each-ref --format=REF_FORMAT`. */
export function parseRefs(out: string): Ref[] {
  const refs: Ref[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [full, obj, peeled, upstream, track, head] = line.split('\0');
    let kind: Ref['kind'];
    let name: string;
    if (full.startsWith('refs/heads/')) {
      kind = 'head';
      name = full.slice(11);
    } else if (full.startsWith('refs/remotes/')) {
      kind = 'remote';
      name = full.slice(13);
      if (name.endsWith('/HEAD')) continue;
    } else if (full.startsWith('refs/tags/')) {
      kind = 'tag';
      name = full.slice(10);
    } else if (full === 'refs/stash') {
      kind = 'stash';
      name = 'stash';
    } else continue;
    const ref: Ref = { name, full, kind, hash: peeled || obj };
    if (upstream) {
      ref.upstream = upstream;
      if (track.includes('gone')) ref.gone = true;
      const a = /ahead (\d+)/.exec(track);
      const b = /behind (\d+)/.exec(track);
      ref.ahead = a ? +a[1] : 0;
      ref.behind = b ? +b[1] : 0;
    }
    if (head === '*') ref.current = true;
    refs.push(ref);
  }
  return refs;
}

export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s';

/** Parses `git log -z --format=LOG_FORMAT`. */
export function parseLog(out: string, repoId: number): CommitRow[] {
  const rows: CommitRow[] = [];
  let start = 0;
  const len = out.length;
  while (start < len) {
    let end = out.indexOf('\0', start);
    if (end < 0) end = len;
    if (end > start) {
      const f = out.slice(start, end).split('\x1f');
      if (f.length >= 7) rows.push([f[0], f[1], f[2], f[3], +f[4], +f[5], f[6], repoId]);
    }
    start = end + 1;
  }
  return rows;
}

/** Parses `git diff-tree -r -z --raw --numstat` (raw records followed by numstat records). */
export function parseRawNumstat(out: string): CommitFile[] {
  const tokens = out.split('\0');
  const files: CommitFile[] = [];
  const byPath = new Map<string, CommitFile>();
  let i = 0;
  for (; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok.startsWith(':')) break;
    const status = tok.slice(tok.lastIndexOf(' ') + 1);
    const letter = status[0];
    let path = tokens[++i];
    let orig: string | undefined;
    if (letter === 'R' || letter === 'C') {
      orig = path;
      path = tokens[++i];
    }
    const f: CommitFile = { path, status: letter };
    if (orig) f.orig = orig;
    files.push(f);
    byPath.set(path, f);
  }
  for (; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(tok);
    if (!m) continue;
    let path = m[3];
    if (!path) {
      i += 2;
      path = tokens[i];
    }
    const f = byPath.get(path);
    if (f && m[1] !== '-') {
      f.add = +m[1];
      f.del = +m[2];
    }
  }
  return files;
}

/** Parses `git diff --name-status -z`. */
export function parseNameStatus(out: string): CommitFile[] {
  const tokens = out.split('\0');
  const files: CommitFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const st = tokens[i];
    if (!st) continue;
    const letter = st[0];
    let path = tokens[++i];
    let orig: string | undefined;
    if (letter === 'R' || letter === 'C') {
      orig = path;
      path = tokens[++i];
    }
    const f: CommitFile = { path, status: letter };
    if (orig) f.orig = orig;
    files.push(f);
  }
  return files;
}
