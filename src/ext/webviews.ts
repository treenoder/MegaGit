// Webviews: the Commit view (side bar), the Log view (bottom panel), the Guide tab and preview dialogs.
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { ActionContext, runAction } from '../core/actions';
import { App } from '../core/app';
import { LogFilter } from '../core/git/types';
import { DialogResult, DialogSpec } from '../core/host';
import { getLang, t } from '../core/i18n';
import { CommitBackend } from '../core/views/commit';
import { DialogService } from '../core/views/dialogs';
import { LogBackend } from '../core/views/log';

type Kind = 'commit' | 'log' | 'guide' | 'dialog';
interface Request {
  type: string;
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

/** Commands a webview may run besides MegaGit's own. */
const ALLOWED_COMMANDS = new Set(['git.clone', 'workbench.action.openSettings']);
/** A dialog needs this much room to be shown on top of the Log view; otherwise it opens in its own tab. */
const MIN_OVERLAY = { w: 560, h: 440 };

export class Views {
  readonly dialogs = new DialogService((id, spec) => this.presentDialog(id, spec));
  private commitView?: vscode.WebviewView;
  private logView?: vscode.WebviewView;
  private guidePanel?: vscode.WebviewPanel;
  private dialogPanel?: vscode.WebviewPanel;
  private logViewport = { w: 0, h: 0 };
  private guideTopic?: string;
  /** Requests served per view, for diagnostics and the smoke test. */
  readonly served: Record<string, number> = {};
  private readonly commitBackend: CommitBackend;
  private readonly logBackend: LogBackend;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly app: App,
  ) {
    this.commitBackend = new CommitBackend(app, (e, d) => this.post(this.commitView?.webview, e, d));
    this.logBackend = new LogBackend(app, (e, d) => this.post(this.logView?.webview, e, d));
    const opts = { webviewOptions: { retainContextWhenHidden: true } };
    ctx.subscriptions.push(
      vscode.window.registerWebviewViewProvider('megagit.commit', { resolveWebviewView: v => this.resolve(v, 'commit') }, opts),
      vscode.window.registerWebviewViewProvider('megagit.log', { resolveWebviewView: v => this.resolve(v, 'log') }, opts),
      { dispose: () => (this.commitBackend.dispose(), this.logBackend.dispose()) },
    );
  }

  /** Is any MegaGit UI on screen? Background refreshes are postponed otherwise. */
  anyVisible(): boolean {
    return !!(this.commitView?.visible || this.logView?.visible || this.dialogPanel?.visible);
  }

  private post(webview: vscode.Webview | undefined, name: string, data: unknown): void {
    void webview?.postMessage({ type: 'ev', name, data });
  }

  private html(webview: vscode.Webview, view: Kind): string {
    const uri = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', file)).toString();
    const nonce = randomBytes(16).toString('hex');
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:; script-src 'nonce-${nonce}';`;
    return `<!DOCTYPE html><html lang="${getLang()}"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="${uri('codicon.css')}"><link rel="stylesheet" href="${uri('web.css')}"></head>
<body data-view="${view}" data-lang="${getLang()}"><div id="app"></div><script nonce="${nonce}" src="${uri('web.js')}"></script></body></html>`;
  }

  private setup(webview: vscode.Webview, kind: Kind): void {
    webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'dist')] };
    webview.onDidReceiveMessage((m: Request) => void this.serve(webview, kind, m));
    webview.html = this.html(webview, kind);
  }

  private resolve(view: vscode.WebviewView, kind: 'commit' | 'log'): void {
    if (kind === 'commit') this.commitView = view;
    else this.logView = view;
    this.setup(view.webview, kind);
    view.onDidChangeVisibility(() => {
      if (view.visible) this.app.repos.flushDirty();
      this.updateBadge();
    });
    view.onDidDispose(() => {
      if (kind === 'commit') this.commitView = undefined;
      else this.logView = undefined;
    });
    this.app.repos.flushDirty();
    this.updateBadge();
  }

  /** Number of changed files on the activity-bar icon. */
  updateBadge(): void {
    if (!this.commitView) return;
    const n = this.app.repos.repos.reduce((sum, r) => sum + (r.status?.files.length ?? 0), 0);
    this.commitView.badge = n ? { value: n, tooltip: t('{0} changed files', n) } : undefined;
  }

  /** Re-creates the pages (after the language changed). */
  reload(): void {
    if (this.commitView) this.commitView.webview.html = this.html(this.commitView.webview, 'commit');
    if (this.logView) this.logView.webview.html = this.html(this.logView.webview, 'log');
    if (this.guidePanel) this.guidePanel.webview.html = this.html(this.guidePanel.webview, 'guide');
  }

  private async serve(webview: vscode.Webview, kind: Kind, m: Request): Promise<void> {
    if (m?.type !== 'req') return;
    this.served[kind + '.' + m.method] = (this.served[kind + '.' + m.method] ?? 0) + 1;
    try {
      const result = await this.handle(kind, m.method, m.params ?? {});
      void webview.postMessage({ type: 'res', id: m.id, result });
    } catch (e) {
      console.error(e);
      void webview.postMessage({ type: 'res', id: m.id, error: e instanceof Error ? e.message : String(e) });
    }
  }

  private async handle(kind: Kind, method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'dialogResult': {
        this.dialogs.result(p.id as number, p.result as DialogResult | undefined);
        if (kind === 'dialog') {
          const panel = this.dialogPanel;
          this.dialogPanel = undefined;
          panel?.dispose();
        }
        return;
      }
      case 'command': {
        const id = String(p.id);
        if (id.startsWith('megagit.') || ALLOWED_COMMANDS.has(id)) void vscode.commands.executeCommand(id, ...((p.args as unknown[]) ?? []));
        return;
      }
      case 'viewport':
        if (kind === 'log') this.logViewport = p as { w: number; h: number };
        return;
    }
    if (kind === 'log') return this.logBackend.handle(method, p);
    if (kind === 'commit') return this.commitBackend.handle(method, p);
    if (kind === 'guide') {
      if (method === 'init') return { topic: this.guideTopic };
      if (method === 'action') return runAction(this.app, p.id as string, p.ctx as ActionContext);
    }
    if (kind === 'dialog' && method === 'init') return this.dialogs.current();
    return undefined;
  }

  // ------------------------------------------------------------------ dialogs

  private presentDialog(id: number, spec: DialogSpec): void {
    if (this.logView?.visible && this.logViewport.w >= MIN_OVERLAY.w && this.logViewport.h >= MIN_OVERLAY.h) {
      this.post(this.logView.webview, 'dialog', { id, spec });
      return;
    }
    if (this.dialogPanel) {
      this.dialogPanel.title = spec.title;
      this.dialogPanel.reveal();
      this.post(this.dialogPanel.webview, 'dialog', { id, spec });
      return;
    }
    const panel = vscode.window.createWebviewPanel('megagit.dialog', spec.title, { viewColumn: vscode.ViewColumn.Active }, {});
    panel.iconPath = vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'icon.svg');
    this.dialogPanel = panel;
    panel.onDidDispose(() => {
      if (this.dialogPanel !== panel) return;
      // Closed with the tab's ✕: same as Cancel.
      this.dialogPanel = undefined;
      this.dialogs.cancelAll();
    });
    this.setup(panel.webview, 'dialog'); // the page asks for the pending dialog with "init"
  }

  // ------------------------------------------------------------------ show…

  showCommit(): void {
    void vscode.commands.executeCommand('megagit.commit.focus').then(() => this.post(this.commitView?.webview, 'focusMessage', undefined));
  }

  showLog(filter?: LogFilter, select?: { repo: number; hash: string }, focusSearch = false): void {
    if (filter || select) this.logBackend.setFilter(filter ?? {}, select);
    void vscode.commands.executeCommand('megagit.log.focus').then(() => {
      if (focusSearch) this.post(this.logView?.webview, 'focusSearch', undefined);
    });
  }

  showGuide(topic?: string): void {
    this.guideTopic = topic;
    if (this.guidePanel) {
      this.guidePanel.reveal();
      if (topic) this.post(this.guidePanel.webview, 'topic', topic);
      return;
    }
    const panel = vscode.window.createWebviewPanel('megagit.guide', t('MegaGit Guide'), { viewColumn: vscode.ViewColumn.Active }, { retainContextWhenHidden: true });
    panel.iconPath = vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'icon.svg');
    this.guidePanel = panel;
    panel.onDidDispose(() => (this.guidePanel = undefined));
    this.setup(panel.webview, 'guide');
  }
}
