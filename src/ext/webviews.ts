// Webviews: the Commit view (side bar), the Log view (bottom panel), the Guide and Tutorial tabs and preview dialogs.
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { ActionContext, runAction } from '../core/actions';
import { App } from '../core/app';
import { LogFilter } from '../core/git/types';
import { DialogResult, DialogSpec } from '../core/host';
import { getLang, t } from '../core/i18n';
import type { Tutorial } from '../core/tutorial/engine';
import { CommitBackend } from '../core/views/commit';
import { DialogService } from '../core/views/dialogs';
import { LogBackend } from '../core/views/log';

type Kind = 'commit' | 'log' | 'guide' | 'dialog' | 'tutorial';
interface Request {
  type: string;
  /** Given by the page and sent back with the answer; the page tells its own requests by it. */
  id: string;
  method: string;
  params?: Record<string, unknown>;
}

/** Commands a webview may run besides MegaGit's own. */
const ALLOWED_COMMANDS = new Set(['git.clone', 'workbench.action.openSettings']);
/** A page on screen that has asked for nothing after this long has not started. */
const PAGE_START_MS = 8000;
/** Requests that were waiting while the extension host was busy are served in this time. */
const PAGE_GRACE_MS = 500;
/** How many times the content of such a page is loaded again. */
const PAGE_RELOADS = 2;
/** A dialog needs this much room to be shown on top of the Log view; otherwise it opens in its own tab. */
const MIN_OVERLAY = { w: 560, h: 440 };

export class Views {
  readonly dialogs = new DialogService((id, spec) => this.presentDialog(id, spec));
  private commitView?: vscode.WebviewView;
  private logView?: vscode.WebviewView;
  private guidePanel?: vscode.WebviewPanel;
  private dialogPanel?: vscode.WebviewPanel;
  private tutorialPanel?: vscode.WebviewPanel;
  private tutorial?: Tutorial;
  private logViewport = { w: 0, h: 0 };
  private guideTopic?: string;
  /** Requests served per view, for diagnostics and the smoke test. */
  readonly served: Record<string, number> = {};
  /** Pages that have asked for something: their script is running. */
  private readonly alive = new WeakSet<vscode.Webview>();
  private readonly notes: string[] = [];
  /** Writes a line to the log of the extension. */
  log?: (line: string) => void;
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
    return !!(this.commitView?.visible || this.logView?.visible || this.dialogPanel?.visible || (this.tutorial?.active && this.tutorialPanel?.visible));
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
<body data-view="${view}" data-lang="${getLang()}"><div id="app"><div class="boot" style="padding:28px 0;text-align:center;opacity:.6">${t('Loading MegaGit…')}</div></div><script nonce="${nonce}" src="${uri('web.js')}"></script></body></html>`;
  }

  private setup(webview: vscode.Webview, kind: Kind): void {
    webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'dist')] };
    webview.onDidReceiveMessage((m: Request) => void this.serve(webview, kind, m));
    webview.html = this.html(webview, kind);
  }

  /** What went wrong with the pages in this window (kept for the diagnostics). */
  private note(line: string): void {
    this.notes.push(`${new Date().toLocaleTimeString()} ${line}`);
    if (this.notes.length > 20) this.notes.shift();
    this.log?.(line);
  }

  /** For "Copy Diagnostics": the state of the pages. */
  diagnostics(): Record<string, unknown> {
    return {
      commit: this.commitView ? { visible: this.commitView.visible, started: this.alive.has(this.commitView.webview) } : 'not opened',
      log: this.logView ? { visible: this.logView.visible, started: this.alive.has(this.logView.webview) } : 'not opened',
      notes: this.notes,
    };
  }

  /**
   * A page that is on screen asks for its data within a moment. One that does not has not started: IDEs sometimes
   * leave a webview empty when it was created while the window was busy. Its content is then loaded again.
   */
  private watch(view: vscode.WebviewView, kind: 'commit' | 'log'): void {
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (): void => {
      if (this.alive.has(view.webview) || !view.visible || (kind === 'commit' ? this.commitView : this.logView) !== view) return;
      if (attempt >= PAGE_RELOADS) return this.note(`The ${kind} page has not started after ${PAGE_RELOADS} reloads.`);
      attempt++;
      this.note(`The ${kind} page did not start in ${PAGE_START_MS / 1000} s: loading it again.`);
      try {
        view.webview.html = this.html(view.webview, kind);
      } catch {
        return; // the view is gone
      }
      arm();
    };
    // The time is counted only while the page is on screen: the IDE does not draw a hidden one. When the extension
    // host itself was busy all that time, the timer is late and the requests of the page are waiting right behind it:
    // they are let in before the page is judged, so a page that did start is not loaded again.
    const arm = (): void => {
      clearTimeout(timer);
      if (!this.alive.has(view.webview) && view.visible) timer = setTimeout(() => (timer = setTimeout(check, PAGE_GRACE_MS)), PAGE_START_MS);
    };
    view.onDidChangeVisibility(arm);
    view.onDidDispose(() => clearTimeout(timer));
    arm();
  }

  private resolve(view: vscode.WebviewView, kind: 'commit' | 'log'): void {
    if (kind === 'commit') this.commitView = view;
    else this.logView = view;
    this.setup(view.webview, kind);
    this.watch(view, kind);
    view.onDidChangeVisibility(() => {
      if (view.visible) this.app.repos.flushDirty();
      if (view.visible && kind === 'log') this.app.onActivity.fire('log');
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
    if (this.tutorialPanel) {
      this.tutorialPanel.title = t('Git Tutorial');
      this.tutorialPanel.webview.html = this.html(this.tutorialPanel.webview, 'tutorial');
    }
  }

  private async serve(webview: vscode.Webview, kind: Kind, m: Request): Promise<void> {
    if (m?.type !== 'req') return;
    this.alive.add(webview);
    this.served[kind + '.' + m.method] = (this.served[kind + '.' + m.method] ?? 0) + 1;
    try {
      if (m.method === 'reloadPage') {
        // The page said it is broken and the user asked to load it again.
        webview.html = this.html(webview, kind);
        return;
      }
      if (m.method === 'pageError') this.note(`The ${kind} page failed (${String(m.params?.where)}): ${String(m.params?.text)}`);
      const result = m.method === 'pageError' ? undefined : await this.handle(kind, m.method, m.params ?? {});
      void webview.postMessage({ type: 'res', id: m.id, result });
    } catch (e) {
      console.error(e);
      this.note(`Request ${kind}.${m.method} failed: ${e instanceof Error ? e.stack || e.message : String(e)}`);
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
    if (kind === 'tutorial') return this.tutorial?.handle(method, p);
    return undefined;
  }

  // ------------------------------------------------------------------ dialogs

  private presentDialog(id: number, spec: DialogSpec): void {
    if (this.logView?.visible && this.logViewport.w >= MIN_OVERLAY.w && this.logViewport.h >= MIN_OVERLAY.h) {
      this.post(this.logView.webview, 'dialog', { id, spec });
      // A previous dialog left in its own tab has been cancelled by this one: close the tab.
      const stale = this.dialogPanel;
      this.dialogPanel = undefined;
      stale?.dispose();
      return;
    }
    // A previous dialog may still be drawn over the Log (hidden or too small now): it has been cancelled.
    this.post(this.logView?.webview, 'dialogGone', undefined);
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

  // ------------------------------------------------------------------ tutorial

  /** Connects the tutorial engine: its page is served and kept up to date from here. */
  attachTutorial(tutorial: Tutorial): void {
    this.tutorial = tutorial;
    this.ctx.subscriptions.push({ dispose: tutorial.onState.on(s => this.post(this.tutorialPanel?.webview, 'state', s)) });
  }

  /** Editor column for files and diffs opened while the tutorial page is on screen: next to it, not over it. */
  columnBesideTutorial(): vscode.ViewColumn | undefined {
    const panel = this.tutorialPanel;
    if (!this.tutorial?.active || !panel?.visible || !panel.viewColumn) return undefined;
    return panel.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
  }

  showTutorial(lesson?: string): void {
    const tutorial = this.tutorial;
    if (!tutorial) return;
    if (this.tutorialPanel) {
      this.tutorialPanel.reveal();
      if (lesson) this.post(this.tutorialPanel.webview, 'open', lesson);
      return;
    }
    tutorial.openLesson = lesson;
    const panel = vscode.window.createWebviewPanel('megagit.tutorial', t('Git Tutorial'), { viewColumn: vscode.ViewColumn.Active }, { retainContextWhenHidden: true });
    panel.iconPath = vscode.Uri.joinPath(this.ctx.extensionUri, 'media', 'icon.svg');
    this.tutorialPanel = panel;
    panel.onDidDispose(() => {
      this.tutorialPanel = undefined;
      if (!tutorial.active) return;
      // The practice project is still shown instead of the user's repositories: do not leave them wondering why.
      this.app.host.notify('info', t('The tutorial is still open: MegaGit shows the practice project instead of your repositories.'), [
        { label: t('Back to Tutorial'), run: () => this.showTutorial() },
        { label: t('Exit Tutorial'), run: () => tutorial.exit() },
      ]);
    });
    this.setup(panel.webview, 'tutorial');
  }
}
