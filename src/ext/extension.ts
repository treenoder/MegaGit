// MegaGit — entry point of the VS Code extension. Everything Git-related lives in src/core; this file wires it to the IDE.
import * as path from 'path';
import * as vscode from 'vscode';
import { runAction } from '../core/actions';
import { App } from '../core/app';
import { repoSummary, showBranches } from '../core/branches';
import { Git } from '../core/git/exec';
import { Repo } from '../core/git/repo';
import { setLang, t } from '../core/i18n';
import { hooks, initRepo, stateName } from '../core/ops/misc';
import { debounce } from '../core/util';
import { startAskpass } from './askpass';
import { registerBlame } from './blame';
import { registerContent } from './content';
import { VsHost } from './host';
import { Views } from './webviews';

const config = () => vscode.workspace.getConfiguration('megagit');

function gitPath(): string {
  const own = config().get<string>('gitPath');
  if (own) return own;
  const builtin = vscode.workspace.getConfiguration('git').get<string | string[]>('path');
  return (Array.isArray(builtin) ? builtin[0] : builtin) || 'git';
}

/** Actions exposed as commands: megagit.<id>. */
const ACTION_COMMANDS = ['update', 'push', 'forcePush', 'fetch', 'newBranch', 'stash', 'unstash', 'undoCommit', 'recover', 'remotes', 'identity', 'continue', 'abort', 'newTag'];

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  setLang(config().get<string>('language') ?? 'en');
  const out = vscode.window.createOutputChannel('MegaGit');
  const git = new Git(gitPath());
  git.onLog = e => {
    if (e.quiet && e.code === 0) return;
    out.appendLine(`[${new Date().toLocaleTimeString()}] ${path.basename(e.cwd)}> git ${e.args.join(' ')}  (${e.ms} ms${e.code ? ', exit ' + e.code : ''})`);
    if (e.code && e.stderr.trim()) out.appendLine(e.stderr.trim());
  };
  try {
    git.env = startAskpass(ctx);
  } catch (e) {
    console.error('MegaGit: askpass is unavailable', e);
  }
  const host = new VsHost(ctx, out);
  const app = new App(git, host);
  app.tools.editor = path.join(ctx.extensionPath, 'dist', 'git-editor.js');
  const views = new Views(ctx, app);
  host.views = views;
  app.isActive = () => views.anyVisible();
  registerContent(ctx, app);
  registerBlame(ctx, app);

  // ------------------------------------------------------------------ repositories
  const folders = () => (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
  const discover = () => app.repos.discover(folders(), config().get<number>('scanDepth') ?? 3, config().get<string[]>('ignoredRepositories') ?? []);
  const rediscover = debounce(() => void discover(), 800);
  hooks.rediscover = discover;

  // Working files: one workspace-wide watcher. Git internals: one watcher per repository (they are often excluded from the workspace one).
  const workWatcher = vscode.workspace.createFileSystemWatcher('**');
  const onFs = (uri: vscode.Uri) => {
    if (uri.scheme !== 'file') return;
    if (/[\\/]\.git$/.test(uri.fsPath)) rediscover();
    else app.repos.fsEvent(uri.fsPath);
  };
  ctx.subscriptions.push(workWatcher, workWatcher.onDidChange(onFs), workWatcher.onDidCreate(onFs), workWatcher.onDidDelete(onFs));
  let gitWatchers: vscode.Disposable[] = [];
  const watchGitDirs = () => {
    gitWatchers.forEach(d => d.dispose());
    gitWatchers = [];
    for (const repo of app.repos.repos) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(repo.gitDir), '**'));
      const on = (uri: vscode.Uri) => app.repos.fsEvent(uri.fsPath);
      gitWatchers.push(w, w.onDidChange(on), w.onDidCreate(on), w.onDidDelete(on));
    }
  };
  ctx.subscriptions.push({ dispose: () => gitWatchers.forEach(d => d.dispose()) }, { dispose: () => app.repos.dispose() });

  // ------------------------------------------------------------------ status bar
  const status = vscode.window.createStatusBarItem('megagit.branch', vscode.StatusBarAlignment.Left, 10000);
  status.name = 'MegaGit';
  status.command = 'megagit.branches';
  const currentRepo = (): Repo | undefined => {
    const file = host.activeFile();
    return (file ? app.repos.forPath(file) : undefined) ?? app.repos.repos[0];
  };
  const updateStatus = () => {
    const repo = currentRepo();
    if (!repo) return status.hide();
    const st = repo.status;
    let text = '$(git-branch) ' + (st?.head ?? (st?.oid ? st.oid.slice(0, 8) : '…'));
    if (st?.behind) text += ` ↓${st.behind}`;
    if (st?.ahead) text += ` ↑${st.ahead}`;
    if (st && st.state !== 'none') text += ` $(warning) ${stateName(st.state)}`;
    if (app.multi) text += `  $(repo) ${repo.name}`;
    status.text = text;
    const tip = new vscode.MarkdownString(undefined, true);
    tip.appendMarkdown(`**MegaGit** — ${t('click to switch or manage branches')}\n\n`);
    for (const r of app.repos.repos) tip.appendMarkdown(`$(repo) **${r.name}** — ${repoSummary(r).replace(/[\\`*_{}[\]<>]/g, '\\$&')}\n\n`);
    tip.appendMarkdown(`↑ ${t('commits to push')} · ↓ ${t('commits to get with Update')}`);
    status.tooltip = tip;
    status.backgroundColor = st && st.state !== 'none' ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    status.show();
  };
  const updateStatusSoon = debounce(() => {
    updateStatus();
    views.updateBadge();
  }, 60);
  ctx.subscriptions.push(
    status,
    { dispose: app.repos.onStatus.on(updateStatusSoon) },
    {
      dispose: app.repos.onRepos.on(() => {
        watchGitDirs();
        updateStatusSoon();
        void vscode.commands.executeCommand('setContext', 'megagit.hasRepo', app.repos.repos.length > 0);
      }),
    },
    vscode.window.onDidChangeActiveTextEditor(updateStatusSoon),
    vscode.workspace.onDidChangeWorkspaceFolders(rediscover),
    vscode.window.onDidChangeWindowState(s => {
      // Coming back from another program (a terminal, another Git client): catch up.
      if (!s.focused) return;
      if (!app.repos.repos.length) rediscover();
      else if (views.anyVisible()) void app.repos.refreshAll();
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('megagit') && !e.affectsConfiguration('git.path')) return;
      git.bin = gitPath();
      if (e.affectsConfiguration('megagit.language')) {
        setLang(config().get<string>('language') ?? 'en');
        views.reload();
        updateStatus();
      }
      if (e.affectsConfiguration('megagit.scanDepth') || e.affectsConfiguration('megagit.ignoredRepositories')) rediscover();
      else if (e.affectsConfiguration('megagit.untrackedFiles')) void app.repos.refreshAll();
      if (e.affectsConfiguration('megagit.guidance')) views.reload();
    }),
  );

  // ------------------------------------------------------------------ commands
  const cmd = (id: string, fn: (...args: never[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));
  /** Explorer / editor context menus pass the file as a Uri; from the palette we use the active editor. */
  const fileOf = (uri?: vscode.Uri): { repo: Repo; abs: string; rel: string } | undefined => {
    const abs = uri?.scheme === 'file' ? uri.fsPath : host.activeFile();
    const repo = abs ? app.repos.forPath(abs) : undefined;
    if (!abs || !repo) {
      host.notify('warn', abs ? t('This file is not inside a Git repository.') : t('Open a file in the editor first.'));
      return undefined;
    }
    return { repo, abs, rel: repo.rel(abs) ?? '' };
  };

  for (const id of ACTION_COMMANDS) cmd('megagit.' + id, (repo?: number) => runAction(app, id, { repo: typeof repo === 'number' ? repo : undefined }));
  cmd('megagit.showCommit', () => views.showCommit());
  cmd('megagit.showLog', () => views.showLog());
  cmd('megagit.findCommit', () => views.showLog(undefined, undefined, true));
  cmd('megagit.branches', (repo?: number) => showBranches(app, typeof repo === 'number' ? app.repos.get(repo) : app.multi ? undefined : currentRepo()));
  cmd('megagit.guide', (topic?: string) => views.showGuide(typeof topic === 'string' ? topic : undefined));
  cmd('megagit.refresh', () => app.repos.refreshAll());
  cmd('megagit.rescan', async () => {
    await discover();
    host.notify('info', t('Found repositories: {0}', app.repos.repos.length));
  });
  cmd('megagit.showOutput', () => out.show());
  // Diagnostics (not shown in the palette): what MegaGit sees right now.
  cmd('megagit.debugState', () => ({
    repos: app.repos.repos.map(r => ({ name: r.name, kind: r.info.kind, head: r.status?.head, files: r.status?.files.length, refs: r.refs.length })),
    served: views.served,
    visible: views.anyVisible(),
    status: status.text,
    lang: config().get<string>('language'),
    sample: t('Commit and Push…'),
  }));
  cmd('megagit.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:megagit.megagit'));
  cmd('megagit.revealCommit', (repo: number, hash: string) => views.showLog({ repos: [repo] }, { repo, hash }));
  cmd('megagit.init', async (uri?: vscode.Uri) => {
    let folder = uri?.scheme === 'file' ? uri.fsPath : undefined;
    const all = folders();
    if (!folder && all.length === 1) folder = all[0];
    if (!folder && all.length > 1) folder = await host.pick(all.map(f => ({ label: path.basename(f), description: f, icon: 'folder', value: f })), { title: t('Create Git repository'), placeholder: t('Choose a folder') });
    if (!folder) {
      if (!all.length) host.notify('warn', t('Open a folder first (File → Open Folder), then create a repository in it.'));
      return;
    }
    await initRepo(app, folder);
  });
  cmd('megagit.fileHistory', (uri?: vscode.Uri) => {
    const f = fileOf(uri);
    if (f) return runAction(app, 'history', { repo: f.repo.id, path: f.abs });
  });
  cmd('megagit.compareWithHead', (uri?: vscode.Uri) => {
    const f = fileOf(uri);
    if (f) host.openDiff({ repo: f.repo.root, path: f.rel, left: { ref: 'HEAD' }, right: 'working', pin: true });
  });
  cmd('megagit.rollbackFile', (uri?: vscode.Uri) => {
    const f = fileOf(uri);
    if (!f) return;
    const prefix = f.rel + '/';
    const files = (f.repo.status?.files ?? []).filter(c => c.path === f.rel || c.path.startsWith(prefix));
    if (!files.length) return host.notify('info', t('Nothing to roll back: this file has no uncommitted changes.'));
    return runAction(app, 'rollback', { repo: f.repo.id, files });
  });

  // ------------------------------------------------------------------ start
  void (async () => {
    const version = await git.version();
    if (!version) {
      host.notify('error', t('Git is not installed or not found. Install Git (git-scm.com) or set the "git.path" setting, then reload the window.'), [
        { label: t('Open Settings'), run: () => void vscode.commands.executeCommand('workbench.action.openSettings', 'megagit.gitPath') },
      ]);
      return;
    }
    out.appendLine(`MegaGit started. git ${version}`);
    await discover();
  })();
}

export function deactivate(): void {
  /* subscriptions are disposed by VS Code */
}
