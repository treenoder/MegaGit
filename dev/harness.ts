// Dev harness: hosts the MegaGit webviews in a plain browser, backed by real git.
// It imitates the IDE around them (sidebar, editor area, bottom panel, quick pick, notifications),
// so the whole UI can be developed and checked without launching VS Code.
//
//   node dist/harness.js <workspace folder> [--port 4173]
//
// Query parameters of the page: ?theme=dark|light&lang=en|ru&side=360&panel=330&guidance=full|risky|minimal
import { execFile } from 'child_process';
import { promises as fs, readFileSync } from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { runAction } from '../src/core/actions';
import { App } from '../src/core/app';
import { showBranches } from '../src/core/branches';
import { Git } from '../src/core/git/exec';
import { LogFilter } from '../src/core/git/types';
import { DialogResult, DialogSpec, DiffRequest, Host, NotifyAction, PickItem, RevSide } from '../src/core/host';
import { setLang } from '../src/core/i18n';
import { hooks, initRepo } from '../src/core/ops/misc';
import { Tutorial } from '../src/core/tutorial/engine';
import { CommitBackend } from '../src/core/views/commit';
import { DialogService } from '../src/core/views/dialogs';
import { LogBackend } from '../src/core/views/log';

const argv = process.argv.slice(2);
const workspace = path.resolve(argv.find(a => !a.startsWith('--')) ?? '.');
const port = +(argv[argv.indexOf('--port') + 1] || 4173);
const dist = __dirname;

// ------------------------------------------------------------------ SSE plumbing

const clients = new Map<string, Set<http.ServerResponse>>();
function post(view: string, name: string, data: unknown): void {
  for (const res of clients.get(view) ?? []) res.write(`data: ${JSON.stringify({ type: 'ev', name, data })}\n\n`);
}
const connected = (view: string) => (clients.get(view)?.size ?? 0) > 0;

// ------------------------------------------------------------------ host

type Waiter = (value: unknown) => void;
let askSeq = 0;
const waiters = new Map<number, Waiter>();
function ask<T>(kind: string, payload: object): Promise<T> {
  const id = ++askSeq;
  return new Promise<T>(resolve => {
    waiters.set(id, resolve as Waiter);
    post('shell', kind, { id, ...payload });
  });
}

const settings: Record<string, unknown> = { guidance: 'full', updateMethod: 'ask', untrackedFiles: 'all', logOrder: 'date' };
const state = new Map<string, unknown>();
const toastActions = new Map<number, NotifyAction[]>();
let logViewport = { w: 0, h: 0 };
let guideTopic: string | undefined;

async function sideText(git: Git, repo: string, file: string, side: RevSide): Promise<string> {
  if (side === 'empty') return '';
  if (side === 'working') return fs.readFile(path.join(repo, file), 'utf8').catch(() => '');
  const r = await git.run(repo, ['show', `${side.ref}:${file}`], { ok: [0, 128], ro: true });
  return r.stdout;
}

/** Tiny line diff (LCS) — enough to check that the right sides are requested. */
function lineDiff(a: string, b: string): string {
  const x = a.split('\n');
  const y = b.split('\n');
  const n = x.length;
  const m = y.length;
  if (n * m > 4_000_000) return b.split('\n').map(l => '  ' + l).join('\n');
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) out.push('  ' + x[i++]), j++;
    else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) out.push('+ ' + y[j++]);
    else out.push('- ' + x[i++]);
  }
  return out.join('\n');
}

const sideName = (s: RevSide) => (s === 'empty' ? '(nothing)' : s === 'working' ? 'Your files' : s.ref.slice(0, 12));

class HarnessHost implements Host {
  git!: Git;
  dialogs = new DialogService((id, spec) => this.present(id, spec));

  private present(id: number, spec: DialogSpec): void {
    if (connected('log') && logViewport.h >= 430 && logViewport.w >= 520) post('log', 'dialog', { id, spec });
    else {
      post('log', 'dialogGone', undefined);
      post('shell', 'dialogTab', { title: spec.title });
      post('dialog', 'dialog', { id, spec });
    }
  }

  notify(kind: 'info' | 'warn' | 'error', text: string, actions: NotifyAction[] = [], detail?: string): void {
    const id = ++askSeq;
    toastActions.set(id, actions);
    console.log(`[${kind}] ${text}`);
    post('shell', 'toast', { id, kind, text, actions: actions.map(a => a.label), detail });
  }
  confirm(text: string, detail: string, okLabel: string): Promise<boolean> {
    return ask<boolean>('confirm', { text, detail, okLabel }).then(v => !!v);
  }
  dialog(spec: DialogSpec): Promise<DialogResult | undefined> {
    return this.dialogs.show(spec);
  }
  async pick<T>(items: PickItem<T>[], opts: { title?: string; placeholder?: string }): Promise<T | undefined> {
    const i = await ask<number | undefined>('pick', { ...opts, items: items.map(it => ({ label: it.label, description: it.description, detail: it.detail, icon: it.icon, separator: it.separator })) });
    return typeof i === 'number' ? items[i]?.value : undefined;
  }
  async input(opts: { title: string; prompt?: string; value?: string; placeholder?: string; password?: boolean; validate?: (v: string) => string | undefined }): Promise<string | undefined> {
    let error: string | undefined;
    let value = opts.value;
    for (;;) {
      const v = await ask<string | undefined>('input', { title: opts.title, prompt: opts.prompt, value, placeholder: opts.placeholder, password: opts.password, error });
      if (v === undefined || v === null) return undefined;
      error = opts.validate?.(v);
      if (!error) return v;
      value = v;
    }
  }
  async progress<T>(title: string, task: () => Promise<T>): Promise<T> {
    post('shell', 'progress', { title, on: true });
    try {
      return await task();
    } finally {
      post('shell', 'progress', { title, on: false });
    }
  }
  private async diffText(req: DiffRequest): Promise<string> {
    const [a, b] = await Promise.all([sideText(this.git, req.repo, req.orig ?? req.path, req.left), sideText(this.git, req.repo, req.path, req.right)]);
    return `=== ${req.path}   ${sideName(req.left)}  →  ${sideName(req.right)}\n${lineDiff(a, b)}`;
  }
  openDiff(req: DiffRequest): void {
    void this.diffText(req).then(text => post('shell', 'editor', { title: req.title ?? path.basename(req.path), text, diff: true }));
  }
  openChanges(title: string, reqs: DiffRequest[]): void {
    void Promise.all(reqs.slice(0, 50).map(r => this.diffText(r))).then(texts => post('shell', 'editor', { title, text: texts.join('\n\n'), diff: true }));
  }
  openFile(abs: string): void {
    void fs.readFile(abs, 'utf8').then(
      text => post('shell', 'editor', { title: path.basename(abs), text }),
      () => post('shell', 'editor', { title: path.basename(abs), text: '(file does not exist)' }),
    );
  }
  openMerge(repoRoot: string, relPath: string, ours: string, theirs: string): void {
    void fs.readFile(path.join(repoRoot, relPath), 'utf8').then(text => post('shell', 'editor', { title: `Merge: ${relPath}  (${ours} ← ${theirs})`, text }));
  }
  copy(text: string): void {
    post('shell', 'toast', { id: ++askSeq, kind: 'info', text: 'Copied to clipboard: ' + text.slice(0, 200), actions: [] });
  }
  openExternal(url: string): void {
    post('shell', 'toast', { id: ++askSeq, kind: 'info', text: 'Open in browser: ' + url, actions: [] });
  }
  openFolder(abs: string): void {
    post('shell', 'toast', { id: ++askSeq, kind: 'info', text: 'Open folder in a new window: ' + abs, actions: [] });
  }
  showLog(filter?: LogFilter, select?: { repo: number; hash: string }): void {
    if (filter || select) logBackend.setFilter(filter ?? {}, select);
    post('shell', 'focus', { view: 'log' });
  }
  showCommitView(): void {
    post('shell', 'focus', { view: 'commit' });
  }
  showGuide(topic?: string): void {
    guideTopic = topic;
    post('shell', 'guideTab', {});
    if (topic) post('guide', 'topic', topic);
  }
  async saveFile(defaultName: string, content: string): Promise<void> {
    const file = path.join(workspace, defaultName);
    await fs.writeFile(file, content);
    this.notify('info', 'Saved ' + file);
  }
  activeFile(): string | undefined {
    return undefined;
  }
  getState<T>(key: string, def: T): T {
    return (state.get(key) as T) ?? def;
  }
  setState(key: string, value: unknown): void {
    state.set(key, value);
  }
  setting<T>(key: string): T {
    return settings[key] as T;
  }
  setSetting(key: string, value: unknown): void {
    settings[key] = value;
  }
  // The browser harness has no IDE behind it: no model, and the "agent chat" is the server console.
  async askModel(): Promise<string | undefined> {
    return undefined;
  }
  async sendToAgent(prompt: string): Promise<'chat' | 'clipboard'> {
    console.log('[agent prompt]\n' + prompt);
    return 'clipboard';
  }
  async trash(paths: string[]): Promise<void> {
    for (const p of paths) await fs.rm(p, { recursive: true, force: true });
  }
}

const host = new HarnessHost();
const git = new Git('git');
const cfg = path.join(workspace, '..', 'gitconfig');
git.env = { GIT_CONFIG_NOSYSTEM: '1' };
try {
  readFileSync(cfg);
  git.env.GIT_CONFIG_GLOBAL = cfg;
} catch {
  /* use the user's own git config */
}
host.git = git;
const app = new App(git, host);
app.tools.editor = path.join(dist, 'git-editor.js');
const logBackend = new LogBackend(app, (e, d) => post('log', e, d));
const commitBackend = new CommitBackend(app, (e, d) => post('commit', e, d));
// The tutorial replaces the workspace with its sandbox project while a lesson is open.
const tutorial: Tutorial = new Tutorial({ app, base: path.join(os.tmpdir(), 'megagit-harness-tutorial'), rediscover: () => discover() });
const discover = () => (tutorial.active ? app.repos.discover(tutorial.folders() ?? [], 3, [], false) : app.repos.discover([workspace], 4));
tutorial.onState.on(s => post('tutorial', 'state', s));
tutorial.onMode.on(on => post('shell', 'tutorialMode', { on }));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (tutorial.dispose(), process.exit(0)));
process.on('exit', () => tutorial.dispose());
hooks.rediscover = discover;
app.repos.onStatus.on(() => post('shell', 'status', statusText()));

function statusText(): string {
  const r = app.repos.repos;
  if (!r.length) return 'No repository';
  const heads = new Set(r.map(x => x.status?.head ?? 'detached'));
  return heads.size === 1 ? [...heads][0] + (r.length > 1 ? ` (${r.length})` : '') : `${r.length} repositories`;
}

async function command(id: string, args: unknown[] = []): Promise<void> {
  switch (id) {
    case 'megagit.branches':
      return showBranches(app, typeof args[0] === 'number' ? app.repos.get(args[0]) : undefined);
    case 'megagit.showCommit':
      return host.showCommitView();
    case 'megagit.showLog':
      return host.showLog();
    case 'megagit.init':
      return initRepo(app, tutorial.project ?? workspace);
    case 'megagit.tutorial':
      if (typeof args[0] === 'string') {
        tutorial.openLesson = args[0];
        post('tutorial', 'open', args[0]);
      }
      return post('shell', 'tutorialTab', {});
    case 'megagit.tutorialExit':
      return tutorial.exit();
    case 'megagit.guide':
      return host.showGuide(typeof args[0] === 'string' ? args[0] : undefined);
    default:
      host.notify('info', `Command: ${id}`);
  }
}

async function rpc(view: string, method: string, p: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'dialogResult':
      host.dialogs.result(p.id as number, p.result as DialogResult | undefined);
      post('shell', 'dialogDone', {});
      return;
    case 'command':
      void command(p.id as string, p.args as unknown[]);
      return;
    case 'viewport':
      if (view === 'log') logViewport = p as { w: number; h: number };
      return;
  }
  if (view === 'log') return logBackend.handle(method, p);
  if (view === 'commit') return commitBackend.handle(method, p);
  if (view === 'guide') {
    if (method === 'init') return { topic: guideTopic };
    if (method === 'action') return runAction(app, p.id as string, p.ctx as object);
  }
  if (view === 'dialog' && method === 'init') return host.dialogs.current();
  if (view === 'tutorial') return tutorial.handle(method, p);
  if (view === 'shell') {
    if (method === 'answer') {
      const w = waiters.get(p.id as number);
      waiters.delete(p.id as number);
      w?.(p.value);
    } else if (method === 'toastAction') {
      await toastActions.get(p.id as number)?.[p.index as number]?.run();
    } else if (method === 'init') return { status: statusText(), workspace, tutorial: tutorial.active };
    else if (method === 'refresh') await app.repos.refreshAll();
  }
  return undefined;
}

// ------------------------------------------------------------------ pages

const DARK: Record<string, string> = {
  foreground: '#cccccc', descriptionForeground: '#9d9d9d', 'editor-background': '#1f1f1f', 'sideBar-background': '#181818', 'panel-background': '#181818',
  'panel-border': '#2b2b2b', focusBorder: '#0078d4', 'list-hoverBackground': '#2a2d2e', 'list-inactiveSelectionBackground': '#37373d',
  'list-activeSelectionBackground': '#04395e', 'list-activeSelectionForeground': '#ffffff', 'button-background': '#0078d4', 'button-foreground': '#ffffff',
  'button-hoverBackground': '#026ec1', 'button-secondaryBackground': '#313131', 'button-secondaryForeground': '#cccccc', 'button-secondaryHoverBackground': '#3c3c3c',
  'input-background': '#313131', 'input-foreground': '#cccccc', 'input-border': '#3c3c3c', 'input-placeholderForeground': '#989898', 'badge-background': '#616161',
  'badge-foreground': '#f8f8f8', 'menu-background': '#1f1f1f', 'menu-foreground': '#cccccc', 'menu-border': '#454545', 'menu-selectionBackground': '#0078d4',
  'menu-selectionForeground': '#ffffff', 'menu-separatorBackground': '#454545', 'editorHoverWidget-background': '#202020', 'editorHoverWidget-border': '#454545',
  'editorWidget-background': '#202020', 'editorWidget-border': '#454545', 'textLink-foreground': '#4daafc', 'textCodeBlock-background': '#2b2b2b',
  'charts-blue': '#3794ff', 'charts-green': '#89d185', 'charts-orange': '#d18616', 'charts-purple': '#b180d7', 'charts-red': '#f14c4c', 'charts-yellow': '#cca700',
  'terminal-ansiCyan': '#11a8cd', 'terminal-ansiMagenta': '#bc3fbc', 'gitDecoration-addedResourceForeground': '#81b88b', 'gitDecoration-modifiedResourceForeground': '#e2c08d',
  'gitDecoration-deletedResourceForeground': '#c74e39', 'gitDecoration-renamedResourceForeground': '#73c991', 'gitDecoration-untrackedResourceForeground': '#73c991',
  'gitDecoration-conflictingResourceForeground': '#e4676b', errorForeground: '#f85149', 'editorWarning-foreground': '#cca700', 'testing-iconPassed': '#73c991',
  'scrollbarSlider-background': 'rgba(121,121,121,0.4)', 'scrollbarSlider-hoverBackground': 'rgba(100,100,100,0.7)', 'sideBarSectionHeader-background': 'rgba(128,128,128,0.08)',
  'checkbox-background': '#313131', 'checkbox-border': '#3c3c3c', 'toolbar-hoverBackground': 'rgba(90,93,94,0.31)', 'widget-shadow': 'rgba(0,0,0,0.36)',
  'icon-foreground': '#cccccc', 'inputValidation-errorBorder': '#be1100', 'statusBar-background': '#181818',
};
const LIGHT: Record<string, string> = {
  ...DARK,
  foreground: '#3b3b3b', descriptionForeground: '#717171', 'editor-background': '#ffffff', 'sideBar-background': '#f8f8f8', 'panel-background': '#f8f8f8',
  'panel-border': '#e5e5e5', focusBorder: '#005fb8', 'list-hoverBackground': '#f2f2f2', 'list-inactiveSelectionBackground': '#e4e6f1',
  'list-activeSelectionBackground': '#e8e8e8', 'list-activeSelectionForeground': '#000000', 'button-background': '#005fb8', 'button-hoverBackground': '#0258a8',
  'button-secondaryBackground': '#e5e5e5', 'button-secondaryForeground': '#3b3b3b', 'button-secondaryHoverBackground': '#cccccc', 'input-background': '#ffffff',
  'input-foreground': '#3b3b3b', 'input-border': '#cecece', 'input-placeholderForeground': '#767676', 'badge-background': '#cccccc', 'badge-foreground': '#3b3b3b',
  'menu-background': '#ffffff', 'menu-foreground': '#3b3b3b', 'menu-border': '#cecece', 'menu-selectionBackground': '#005fb8', 'menu-separatorBackground': '#d4d4d4',
  'editorHoverWidget-background': '#f8f8f8', 'editorHoverWidget-border': '#c8c8c8', 'editorWidget-background': '#f8f8f8', 'editorWidget-border': '#c8c8c8',
  'textLink-foreground': '#005fb8', 'textCodeBlock-background': '#ececec', 'charts-blue': '#1a85ff', 'charts-green': '#388a34', 'charts-orange': '#d18616',
  'charts-purple': '#652d90', 'charts-red': '#e51400', 'charts-yellow': '#bf8803', 'terminal-ansiCyan': '#0598bc', 'terminal-ansiMagenta': '#bc05bc',
  'gitDecoration-addedResourceForeground': '#587c0c', 'gitDecoration-modifiedResourceForeground': '#895503', 'gitDecoration-deletedResourceForeground': '#ad0707',
  'gitDecoration-renamedResourceForeground': '#007100', 'gitDecoration-untrackedResourceForeground': '#007100', 'gitDecoration-conflictingResourceForeground': '#ad0707',
  errorForeground: '#f85149', 'editorWarning-foreground': '#bf8803', 'testing-iconPassed': '#388a34', 'scrollbarSlider-background': 'rgba(100,100,100,0.4)',
  'checkbox-background': '#f8f8f8', 'checkbox-border': '#cecece', 'toolbar-hoverBackground': 'rgba(184,184,184,0.31)', 'widget-shadow': 'rgba(0,0,0,0.16)',
  'icon-foreground': '#3b3b3b', 'statusBar-background': '#f8f8f8',
};

function themeCss(theme: string): string {
  const vars = theme === 'light' ? LIGHT : DARK;
  return (
    ':root{' +
    Object.entries(vars).map(([k, v]) => `--vscode-${k}:${v};`).join('') +
    `--vscode-font-family:"Segoe UI",system-ui,sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:Consolas,"Courier New",monospace;--vscode-editor-font-size:13px;color-scheme:${theme === 'light' ? 'light' : 'dark'};}`
  );
}

function viewPage(view: string, q: URLSearchParams): string {
  const theme = q.get('theme') ?? 'dark';
  const lang = q.get('lang') ?? 'en';
  const bg = view === 'guide' || view === 'dialog' || view === 'tutorial' ? 'editor-background' : view === 'log' ? 'panel-background' : 'sideBar-background';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MegaGit ${view}</title>
<link rel="stylesheet" href="/dist/codicon.css"><style>${themeCss(theme)} body{background:var(--vscode-${bg}) !important}</style><link rel="stylesheet" href="/dist/web.css">
</head><body class="vscode-${theme}" data-view="${view}" data-lang="${lang}"><div id="app"></div>
<script>
(function(){
  var key='megagit-state-${view}';
  var es=new EventSource('/events/${view}');
  es.onmessage=function(e){ window.postMessage(JSON.parse(e.data),'*'); };
  window.acquireVsCodeApi=function(){ return {
    postMessage:function(m){ fetch('/rpc/${view}',{method:'POST',body:JSON.stringify(m)}).then(function(r){return r.json()}).then(function(res){ window.postMessage(res,'*'); }); },
    getState:function(){ try{ return JSON.parse(sessionStorage.getItem(key)||'null')||undefined }catch(e){ return undefined } },
    setState:function(s){ sessionStorage.setItem(key,JSON.stringify(s)); }
  }; };
})();
</script><script src="/dist/web.js"></script></body></html>`;
}

function shellPage(q: URLSearchParams): string {
  const theme = q.get('theme') ?? 'dark';
  const side = +(q.get('side') ?? 360);
  const panel = +(q.get('panel') ?? 330);
  const qs = `?theme=${theme}&lang=${q.get('lang') ?? 'en'}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MegaGit harness</title><link rel="stylesheet" href="/dist/codicon.css">
<style>${themeCss(theme)}
*{box-sizing:border-box} html,body{height:100%;margin:0;overflow:hidden}
body{font:13px "Segoe UI",system-ui,sans-serif;color:var(--vscode-foreground);background:var(--vscode-editor-background);display:grid;grid-template-columns:${side}px 1fr;grid-template-rows:1fr ${panel}px 22px}
iframe{border:0;width:100%;height:100%;display:block}
#side{grid-row:1/3;border-right:1px solid var(--vscode-panel-border);display:flex;flex-direction:column;min-height:0;background:var(--vscode-sideBar-background)}
#side .cap,#panel .cap{font-size:11px;text-transform:uppercase;padding:6px 12px;opacity:.8;letter-spacing:.04em;flex:none}
#panel{border-top:1px solid var(--vscode-panel-border);display:flex;flex-direction:column;min-height:0;background:var(--vscode-panel-background)}
#editor{position:relative;min-height:0;min-width:0;display:flex;flex-direction:column}
#tabs{display:flex;background:var(--vscode-sideBar-background);border-bottom:1px solid var(--vscode-panel-border);flex:none;min-height:30px}
.tab{padding:6px 12px;cursor:pointer;border-right:1px solid var(--vscode-panel-border);white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis}
.tab.on{background:var(--vscode-editor-background);border-top:1px solid var(--vscode-focusBorder)}
#content{flex:1;min-height:0;position:relative}
#content>*{position:absolute;inset:0;display:none}
#content>.on{display:block}
#text{margin:0;padding:10px 14px;overflow:auto;font:13px Consolas,monospace;white-space:pre}
#text .a{color:var(--vscode-gitDecoration-addedResourceForeground);background:rgba(70,150,70,.13);display:block}
#text .d{color:var(--vscode-gitDecoration-deletedResourceForeground);background:rgba(200,70,70,.13);display:block}
#text .h{color:var(--vscode-textLink-foreground);font-weight:bold;display:block}
#status{grid-column:1/3;background:var(--vscode-statusBar-background);border-top:1px solid var(--vscode-panel-border);display:flex;align-items:center;gap:14px;padding:0 10px;font-size:12px}
#status span{cursor:pointer;display:inline-flex;align-items:center;gap:4px}
#toasts{position:fixed;right:14px;bottom:30px;display:flex;flex-direction:column;gap:8px;z-index:20;width:440px}
.toast{background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-editorWidget-border);border-radius:4px;padding:10px 12px;box-shadow:0 2px 10px var(--vscode-widget-shadow)}
.toast .row{display:flex;gap:8px;align-items:flex-start}.toast .x{margin-left:auto;cursor:pointer}
.toast .btns{display:flex;gap:6px;justify-content:flex-end;margin-top:8px;flex-wrap:wrap}
.toast.error .ic{color:var(--vscode-errorForeground)}.toast.warn .ic{color:var(--vscode-editorWarning-foreground)}.toast.info .ic{color:var(--vscode-charts-blue)}
button{font:inherit;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:0;border-radius:2px;padding:4px 12px;cursor:pointer}
button.sec{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}
#quick{position:fixed;top:0;left:50%;transform:translateX(-50%);width:620px;max-width:94vw;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-editorWidget-border);border-radius:6px;box-shadow:0 4px 18px var(--vscode-widget-shadow);z-index:30;padding:6px;display:none}
#quick .title{text-align:center;padding:2px 0 6px;font-size:12px;opacity:.85}
#quick input{width:100%;font:inherit;padding:4px 7px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-focusBorder);border-radius:2px;outline:none}
#quick .list{max-height:60vh;overflow:auto;margin-top:4px}
.qi{display:flex;align-items:baseline;gap:8px;padding:3px 8px;cursor:pointer;border-radius:3px}
.qi .codicon{align-self:center;font-size:15px}
.qi.on{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
.qi .de{opacity:.7;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.qi .dt{opacity:.7;font-size:12px;display:block}
.qsep{font-size:11px;color:var(--vscode-textLink-foreground);padding:6px 8px 2px;border-top:1px solid var(--vscode-panel-border);margin-top:3px}
#quick .err{color:var(--vscode-errorForeground);padding:4px 2px 0}#quick .prompt{opacity:.8;padding:4px 2px 0;font-size:12px}
#modal{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:40;display:none;align-items:center;justify-content:center}
#modal .box{background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-editorWidget-border);border-radius:6px;padding:18px 20px;width:460px;white-space:pre-wrap}
#modal .box b{display:block;font-size:14px;margin-bottom:8px}#modal .btns{display:flex;gap:8px;justify-content:flex-end;margin-top:16px}
#prog{opacity:.85}
</style></head><body>
<div id="side"><div class="cap">MegaGit: Commit</div><iframe id="f-commit" src="/view/commit${qs}"></iframe></div>
<div id="editor"><div id="tabs"></div><div id="content"><pre id="text"></pre><iframe id="f-guide" data-src="/view/guide${qs}"></iframe><iframe id="f-dialog" data-src="/view/dialog${qs}"></iframe><iframe id="f-tutorial" data-src="/view/tutorial${qs}"></iframe></div></div>
<div id="panel"><div class="cap">MegaGit: Log</div><iframe id="f-log" src="/view/log${qs}"></iframe></div>
<div id="status"><span id="st-branch"><i class="codicon codicon-git-branch"></i><b id="st-text"></b></span><span id="st-tutorial"><i class="codicon codicon-mortar-board"></i><span id="st-tut-text">Tutorial</span></span><span id="prog"></span><span style="margin-left:auto" id="st-refresh"><i class="codicon codicon-refresh"></i>refresh</span></div>
<div id="toasts"></div><div id="quick"></div><div id="modal"></div>
<script>
var $=function(id){return document.getElementById(id)};
function rpc(method,params){return fetch('/rpc/shell',{method:'POST',body:JSON.stringify({type:'req',id:0,method:method,params:params||{}})}).then(function(r){return r.json()}).then(function(r){return r.result})}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
var tabs=[{id:'text',title:'Welcome'}],cur='text';
function drawTabs(){ $('tabs').innerHTML=tabs.map(function(t){return '<div class="tab'+(t.id===cur?' on':'')+'" data-id="'+t.id+'">'+esc(t.title)+'</div>'}).join('');
  ['text','f-guide','f-dialog','f-tutorial'].forEach(function(id){ $(id).classList.toggle('on',id===cur) }); }
$('tabs').onclick=function(e){var t=e.target.closest('.tab'); if(t){cur=t.dataset.id; drawTabs();}};
function openTab(id,title){ var t=tabs.find(function(x){return x.id===id}); if(!t){t={id:id,title:title};tabs.push(t)} else t.title=title; cur=id; var f=$(id); if(f.dataset&&f.dataset.src&&!f.src) f.src=f.dataset.src; drawTabs(); }
function closeTab(id){ tabs=tabs.filter(function(x){return x.id!==id}); if(cur===id) cur=tabs[tabs.length-1].id; drawTabs(); }
$('text').textContent='MegaGit dev harness.\\nDiffs and files that the extension asks the IDE to open are shown here.';
drawTabs();
var ev={};
ev.status=function(s){ $('st-text').textContent=s };
ev.editor=function(d){ var html=esc(d.text); if(d.diff) html=d.text.split('\\n').map(function(l){var c=l.slice(0,2)==='+ '?'a':l.slice(0,2)==='- '?'d':l.slice(0,3)==='==='?'h':''; return c?'<span class="'+c+'">'+esc(l)+'</span>':esc(l)+'\\n'}).join(''); $('text').innerHTML=html; openTab('text',d.title); };
ev.guideTab=function(){ openTab('f-guide','MegaGit Guide') };
ev.tutorialTab=function(){ openTab('f-tutorial','Git Tutorial') };
ev.tutorialMode=function(d){ $('st-tut-text').textContent=d.on?'Tutorial sandbox':'Tutorial'; $('st-tutorial').style.color=d.on?'var(--vscode-editorWarning-foreground)':''; };
ev.dialogTab=function(d){ openTab('f-dialog',d.title); $('f-dialog').focus(); };
ev.dialogDone=function(){ closeTab('f-dialog') };
ev.focus=function(d){ var f=$('f-'+d.view); f.parentElement.animate([{outline:'2px solid var(--vscode-focusBorder)',outlineOffset:'-2px'},{outline:'2px solid transparent',outlineOffset:'-2px'}],{duration:900}); f.focus(); };
ev.progress=function(d){ $('prog').textContent=d.on?'⟳ '+d.title:'' };
ev.toast=function(d){ var el=document.createElement('div'); el.className='toast '+d.kind; el.dataset.id=d.id;
  el.innerHTML='<div class="row"><i class="ic codicon codicon-'+(d.kind==='info'?'info':d.kind==='warn'?'warning':'error')+'"></i><div class="tx">'+esc(d.text)+'</div><i class="x codicon codicon-close"></i></div>'+
   '<div class="btns">'+(d.detail?'<button class="sec" data-detail="1">Show details</button>':'')+d.actions.map(function(a,i){return '<button data-i="'+i+'">'+esc(a)+'</button>'}).join('')+'</div>';
  el.onclick=function(e){ var b=e.target.closest('button'); if(e.target.closest('.x')) el.remove(); else if(b&&b.dataset.detail) ev.editor({title:'Details',text:d.detail}); else if(b){ el.remove(); rpc('toastAction',{id:d.id,index:+b.dataset.i}); } };
  $('toasts').append(el); if(!d.actions.length) setTimeout(function(){el.remove()},9000); };
ev.confirm=function(d){ var m=$('modal'); m.style.display='flex'; m.innerHTML='<div class="box"><b>'+esc(d.text)+'</b>'+esc(d.detail)+'<div class="btns"><button id="m-ok">'+esc(d.okLabel)+'</button><button class="sec" id="m-no">Cancel</button></div></div>';
  var done=function(v){ m.style.display='none'; rpc('answer',{id:d.id,value:v}) }; $('m-ok').onclick=function(){done(true)}; $('m-no').onclick=function(){done(false)}; $('m-ok').focus(); };
function quick(d,isInput){ var q=$('quick'); q.style.display='block'; var sel=0, shown=[];
  q.innerHTML=(d.title?'<div class="title">'+esc(d.title)+'</div>':'')+'<input '+(d.password?'type="password"':'')+' placeholder="'+esc(d.placeholder||'')+'">'+(isInput?'<div class="prompt">'+esc(d.prompt||'')+'</div><div class="err">'+esc(d.error||'')+'</div>':'<div class="list"></div>');
  var inp=q.querySelector('input'); if(isInput&&d.value){inp.value=d.value; }
  var done=function(v){ q.style.display='none'; document.removeEventListener('mousedown',out,true); rpc('answer',{id:d.id,value:v}) };
  var out=function(e){ if(!q.contains(e.target)) done(undefined) };
  setTimeout(function(){document.addEventListener('mousedown',out,true)},0);
  function draw(){ if(isInput) return; var f=inp.value.toLowerCase(); shown=[]; var html=''; var pendingSep=null;
    d.items.forEach(function(it,i){ if(it.separator){ pendingSep=it.label; return; }
      if(f && (it.label+' '+(it.description||'')+' '+(it.detail||'')).toLowerCase().indexOf(f)<0) return;
      if(pendingSep!==null){ html+='<div class="qsep">'+esc(pendingSep)+'</div>'; pendingSep=null; }
      html+='<div class="qi'+(shown.length===sel?' on':'')+'" data-i="'+i+'">'+(it.icon?'<i class="codicon codicon-'+it.icon+'"></i>':'')+'<div style="min-width:0;flex:1"><span>'+esc(it.label)+'</span> <span class="de">'+esc(it.description||'')+'</span>'+(it.detail?'<span class="dt">'+esc(it.detail)+'</span>':'')+'</div></div>'; shown.push(i); });
    q.querySelector('.list').innerHTML=html; var on=q.querySelector('.qi.on'); if(on) on.scrollIntoView({block:'nearest'}); }
  inp.oninput=function(){ sel=0; draw() };
  inp.onkeydown=function(e){ if(e.key==='Escape') done(undefined); else if(e.key==='Enter') done(isInput?inp.value:shown[sel]); else if(e.key==='ArrowDown'){sel=Math.min(shown.length-1,sel+1);draw();e.preventDefault()} else if(e.key==='ArrowUp'){sel=Math.max(0,sel-1);draw();e.preventDefault()} };
  if(!isInput) q.querySelector('.list').onclick=function(e){ var it=e.target.closest('.qi'); if(it) done(+it.dataset.i) };
  draw(); inp.focus(); if(isInput) inp.select(); }
ev.pick=function(d){ quick(d,false) }; ev.input=function(d){ quick(d,true) };
new EventSource('/events/shell').onmessage=function(e){ var m=JSON.parse(e.data); if(ev[m.name]) ev[m.name](m.data); };
rpc('init').then(function(i){ ev.status(i.status); ev.tutorialMode({on:i.tutorial}); if(i.tutorial||location.hash==='#tutorial') ev.tutorialTab(); });
$('st-tutorial').onclick=function(){ ev.tutorialTab() };
$('st-branch').onclick=function(){ fetch('/rpc/commit',{method:'POST',body:JSON.stringify({type:'req',id:0,method:'command',params:{id:'megagit.branches'}})}) };
$('st-refresh').onclick=function(){ rpc('refresh') };
</script></body></html>`;
}

// ------------------------------------------------------------------ server

const TYPES: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf', '.map': 'application/json' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.searchParams.get('guidance')) settings.guidance = url.searchParams.get('guidance');
  if (!parts.length || parts[0] === 'view') setLang(url.searchParams.get('lang') ?? 'en');
  if (!parts.length) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(shellPage(url.searchParams));
  } else if (parts[0] === 'view') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(viewPage(parts[1], url.searchParams));
  } else if (parts[0] === 'dist') {
    const file = path.join(dist, path.basename(parts[1] ?? ''));
    fs.readFile(file).then(
      buf => res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(buf),
      () => res.writeHead(404).end(),
    );
  } else if (parts[0] === 'events') {
    const view = parts[1];
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(':ok\n\n');
    const set = clients.get(view) ?? new Set();
    set.add(res);
    clients.set(view, set);
    req.on('close', () => set.delete(res));
  } else if (parts[0] === 'rpc' && req.method === 'POST') {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      const m = JSON.parse(body) as { id: number; method: string; params: Record<string, unknown> };
      rpc(parts[1], m.method, m.params ?? {}).then(
        result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'res', id: m.id, result })),
        (e: unknown) => {
          console.error(e);
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'res', id: m.id, error: String(e instanceof Error ? e.message : e) }));
        },
      );
    });
  } else if (parts[0] === 'fixture') {
    // Rebuild the demo workspace: /fixture or /fixture?conflict=1
    const args = [path.join(dist, '..', 'dev', 'fixture.mjs'), path.dirname(workspace)];
    if (url.searchParams.get('conflict')) args.push('--conflict');
    execFile(process.execPath, args, err => {
      void discover().then(() => res.writeHead(200).end(err ? String(err) : 'ok'));
    });
  } else res.writeHead(404).end();
});

// Poll for changes made outside (the IDE uses file watchers instead).
setInterval(() => void app.repos.refreshAll(), 4000).unref?.();

void discover().then(() => {
  server.listen(port, '127.0.0.1', () => console.log(`MegaGit harness: http://localhost:${port}/  (workspace: ${workspace}, ${app.repos.repos.length} repositories)`));
});
