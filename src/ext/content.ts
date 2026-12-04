// Read-only documents with file contents from Git history: megagit:/<path>?{"repo","ref","path"}
import * as vscode from 'vscode';
import { App } from '../core/app';
import { RevSide } from '../core/host';

export const SCHEME = 'megagit';

interface Query {
  repo: string;
  /** Empty ref = an empty document (the "nothing" side of an added or deleted file). */
  ref: string;
  path: string;
}

/** `ref` may be a commit, a branch, or an index stage like ":1" / ":2" / ":3". */
export function revUri(repo: string, relPath: string, ref: string): vscode.Uri {
  const q: Query = { repo, ref, path: relPath };
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + relPath.replace(/^\/+/, ''), query: JSON.stringify(q) });
}

export function sideUri(repo: string, relPath: string, side: RevSide): vscode.Uri {
  if (side === 'working') return vscode.Uri.file(repo + '/' + relPath);
  return revUri(repo, relPath, side === 'empty' ? '' : side.ref);
}

/** The reverse of sideUri: what a document shown in a diff is. undefined = not a document MegaGit knows. */
export function uriSide(uri: vscode.Uri): RevSide | undefined {
  if (uri.scheme === 'file') return 'working';
  if (uri.scheme !== SCHEME) return undefined;
  try {
    const q = JSON.parse(uri.query) as Query;
    return q.ref ? { ref: q.ref } : 'empty';
  } catch {
    return undefined;
  }
}

export function registerContent(ctx: vscode.ExtensionContext, app: App): void {
  const changed = new vscode.EventEmitter<vscode.Uri>();
  const provider: vscode.TextDocumentContentProvider = {
    onDidChange: changed.event,
    async provideTextDocumentContent(uri) {
      let q: Query;
      try {
        q = JSON.parse(uri.query) as Query;
      } catch {
        return '';
      }
      if (!q.ref) return '';
      // Works for commits ("abc123:path") and for index stages (":2:path").
      const res = await app.git.run(q.repo, ['show', `${q.ref}:${q.path}`], { ok: [0, 128], ro: true, quiet: true });
      return res.code === 0 ? res.stdout : '';
    },
  };
  ctx.subscriptions.push(
    changed,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider),
    // Documents that follow a moving name (HEAD, a branch) are refreshed when the repository changes.
    {
      dispose: app.repos.onRefs.on(repo => {
        for (const doc of vscode.workspace.textDocuments) {
          if (doc.uri.scheme !== SCHEME) continue;
          try {
            const q = JSON.parse(doc.uri.query) as Query;
            if (q.repo === repo.root && q.ref && !/^[0-9a-f]{40}(\^\d*)?$/.test(q.ref)) changed.fire(doc.uri);
          } catch {
            /* not ours */
          }
        }
      }),
    },
  );
}
