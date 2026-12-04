// MegaGit — entry point of the VS Code extension. Everything Git-related lives in src/core; this file wires it to the IDE.
import { mkdirSync } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { runAction } from '../core/actions';
import { generateMessage, stopWaiting } from '../core/ai';
import { AutoFetch } from '../core/autofetch';
import { App } from '../core/app';
import { repoSummary, showBranches } from '../core/branches';
import { Git } from '../core/git/exec';
import { Repo } from '../core/git/repo';
import { setLang, t, tn } from '../core/i18n';
import { hooks, initRepo, stateName } from '../core/ops/misc';
import { Tutorial } from '../core/tutorial/engine';
import { debounce } from '../core/util';
import { agentDoor } from './agent';
import { startAskpass } from './askpass';
import { registerBlame } from './blame';
import { SCHEME as CONTENT_SCHEME, registerContent } from './content';
import { VsHost } from './host';
import { registerDiffSides } from './diff-sides';
import { registerHunkMarks } from './hunk-marks';
import { Views } from './webviews';

const config = () => vscode.workspace.getConfiguration('megagit');

function gitPath(): string {
  const own = config().get<string>('gitPath');
  if (own) return own;
  const builtin = vscode.workspace.getConfiguration('git').get<string | string[]>('path');
  return (Array.isArray(builtin) ? builtin[0] : builtin) || 'git';
}

/** Actions exposed as commands: megagit.<id>. */
/** Removes the tutorial sandbox when the window closes. */
let closeTutorial: (() => void) | undefined;

const ACTION_COMMANDS = ['interactiveRebase', 'worktrees', 'update', 'push', 'forcePush', 'fetch', 'newBranch', 'stash', 'unstash', 'undoCommit', 'recover', 'remotes', 'identity', 'continue', 'abort', 'newTag'];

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
  views.log = line => out.appendLine(`[${new Date().toLocaleTimeString()}] ${line}`);
  host.views = views;
  app.isActive = () => views.anyVisible();
  registerContent(ctx, app);
  registerBlame(ctx, app);
  const hunkMarks = registerHunkMarks(ctx, app);
  const diffSides = registerDiffSides(ctx, (original, modified) => host.sideNotes(original, modified));
  // Background fetch: checked once a minute, runs only while this window is in use.
  const autoFetch = new AutoFetch(app, { minutes: () => config().get<number>('autoFetch') ?? 0, focused: () => vscode.window.state.focused });
  const autoFetchTimer = setInterval(() => void autoFetch.tick().catch(() => undefined), 60_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(autoFetchTimer) });

  // ------------------------------------------------------------------ repositories
  // While a tutorial lesson is open, MegaGit shows its sandbox project instead of the workspace.
  let tutorial: Tutorial | undefined;
  const folders = () => tutorial?.folders() ?? (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
  const discover = () =>
    tutorial?.active
      ? app.repos.discover(folders(), 3, [], false)
      : app.repos.discover(folders(), config().get<number>('scanDepth') ?? 3, config().get<string[]>('ignoredRepositories') ?? []);
  /** A routine look around (a `.git` appeared or went, folders changed): repositories are re-read only when the set changed. */
  const rescan = () =>
    tutorial?.active
      ? app.repos.discover(folders(), 3, [], false, true)
      : app.repos.discover(folders(), config().get<number>('scanDepth') ?? 3, config().get<string[]>('ignoredRepositories') ?? [], true, true);
  const rediscover = debounce(() => void rescan(), 800);
  hooks.rediscover = discover;

  // Working files: one workspace-wide watcher. Git internals: one watcher per repository (they are often excluded from the workspace one).
  const workWatcher = vscode.workspace.createFileSystemWatcher('**');
  /** `changed`: the entry was modified, not created or deleted. A `.git` folder is "modified" by every git command, which says nothing about new repositories. */
  const onFs = (uri: vscode.Uri, changed = false) => {
    if (uri.scheme !== 'file') return;
    if (/[\\/]\.git$/.test(uri.fsPath)) {
      if (!changed) rediscover();
    } else app.repos.fsEvent(uri.fsPath);
  };
  ctx.subscriptions.push(workWatcher, workWatcher.onDidChange(uri => onFs(uri, true)), workWatcher.onDidCreate(uri => onFs(uri)), workWatcher.onDidDelete(uri => onFs(uri)));
  let gitWatchers: vscode.Disposable[] = [];
  const watchGitDirs = () => {
    gitWatchers.forEach(d => d.dispose());
    gitWatchers = [];
    // A worktree keeps its branches in the git directory of the main repository: that one is watched too.
    const dirs = new Set(app.repos.repos.flatMap(r => [r.gitDir, r.commonDir]));
    for (const dir of dirs) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '**'));
      const on = (uri: vscode.Uri) => app.repos.fsEvent(uri.fsPath);
      gitWatchers.push(w, w.onDidChange(on), w.onDidCreate(on), w.onDidDelete(on));
    }
  };
  ctx.subscriptions.push({ dispose: () => gitWatchers.forEach(d => d.dispose()) }, { dispose: () => app.repos.dispose() });

  // ------------------------------------------------------------------ tutorial
  const inside = (root: string, uri: vscode.Uri | undefined): boolean => {
    if (!uri) return false;
    let file = uri.scheme === 'file' ? uri.fsPath : '';
    if (uri.scheme === CONTENT_SCHEME) {
      try {
        file = (JSON.parse(uri.query) as { repo?: string }).repo ?? '';
      } catch {
        /* not ours */
      }
    }
    const rel = file ? path.relative(root, file) : '..';
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  /** Before sandbox files are rebuilt or removed: nothing may keep showing (or ask to save) them. */
  const releaseSandbox = async (root: string) => {
    for (const doc of vscode.workspace.textDocuments) if (doc.isDirty && inside(root, doc.uri)) await doc.save();
    const tabs = vscode.window.tabGroups.all
      .flatMap(g => g.tabs)
      .filter(tab => {
        const input = tab.input as { uri?: vscode.Uri; original?: vscode.Uri; modified?: vscode.Uri; result?: vscode.Uri } | undefined;
        return inside(root, input?.uri) || inside(root, input?.original) || inside(root, input?.modified) || inside(root, input?.result);
      });
    if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
  };
  tutorial = new Tutorial({ app, base: path.join(ctx.globalStorageUri.fsPath, 'tutorial'), rediscover: discover, release: releaseSandbox });
  views.attachTutorial(tutorial);
  closeTutorial = () => tutorial?.dispose();
  // The sandbox lives outside the workspace, so it needs a watcher of its own.
  let sandboxWatcher: vscode.Disposable[] = [];
  const tutorialItem = vscode.window.createStatusBarItem('megagit.tutorial', vscode.StatusBarAlignment.Left, 10001);
  tutorialItem.command = 'megagit.tutorial';
  const tutorialMode = (on: boolean) => {
    sandboxWatcher.forEach(d => d.dispose());
    sandboxWatcher = [];
    void vscode.commands.executeCommand('setContext', 'megagit.tutorial', on);
    if (!on || !tutorial) return tutorialItem.hide();
    try {
      mkdirSync(tutorial.root, { recursive: true });
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(tutorial.root), '**'));
      sandboxWatcher = [w, w.onDidChange(uri => onFs(uri, true)), w.onDidCreate(uri => onFs(uri)), w.onDidDelete(uri => onFs(uri))];
    } catch (e) {
      console.error('MegaGit: the tutorial sandbox is not watched', e); // the tutorial polls as well
    }
    tutorialItem.name = t('MegaGit: Tutorial');
    tutorialItem.text = '$(mortar-board) ' + t('Tutorial sandbox');
    tutorialItem.tooltip = tooltip(
      t('click to return to the tutorial'),
      [t('MegaGit is showing the practice project. Your own repositories are hidden and untouched until you exit the tutorial.')],
      [link(t('Back to Tutorial'), 'megagit.tutorial')],
    );
    tutorialItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    tutorialItem.show();
  };
  ctx.subscriptions.push(tutorialItem, { dispose: tutorial.onMode.on(tutorialMode) }, { dispose: () => sandboxWatcher.forEach(d => d.dispose()) });

  // ------------------------------------------------------------------ status bar
  // Three neighbours on the left, each a shortcut:
  //   branch → Branches popup · incoming/outgoing commits → Update or Push · changed files → Commit view.
  const status = vscode.window.createStatusBarItem('megagit.branch', vscode.StatusBarAlignment.Left, 10000);
  status.command = 'megagit.branches';
  const syncItem = vscode.window.createStatusBarItem('megagit.sync', vscode.StatusBarAlignment.Left, 9999);
  const changesItem = vscode.window.createStatusBarItem('megagit.changes', vscode.StatusBarAlignment.Left, 9998);
  changesItem.command = 'megagit.showCommit';
  const currentRepo = (): Repo | undefined => {
    const file = host.activeFile();
    return (file ? app.repos.forPath(file) : undefined) ?? app.repos.repos[0];
  };
  /** Commands the links of a status bar hint may run. */
  const TIP_COMMANDS = ['megagit.branches', 'megagit.showCommit', 'megagit.showLog', 'megagit.update', 'megagit.push', 'megagit.fetch', 'megagit.tutorial'];
  const link = (label: string, command: string, ...args: unknown[]) => `[${label}](command:${command}${args.length ? '?' + encodeURIComponent(JSON.stringify(args)) : ''})`;
  const plain = (text: string) => text.replace(/[\\`*_{}[\]<>$|]/g, '\\$&');
  /**
   * The hint of a status bar item. It always ends with links: the IDE keeps a hint with links open while the mouse
   * is over it (so a long list can be scrolled), and closes one without links the moment the mouse moves onto it.
   */
  const tooltip = (action: string, lines: string[], links: string[]): vscode.MarkdownString => {
    const tip = new vscode.MarkdownString(undefined, true);
    tip.isTrusted = { enabledCommands: TIP_COMMANDS };
    tip.appendMarkdown(`**MegaGit** — ${action}`);
    for (const line of lines) tip.appendMarkdown('\n\n' + line);
    tip.appendMarkdown('\n\n' + links.join(' · '));
    return tip;
  };
  /**
   * Shows a status bar item. Its properties are assigned only when something has changed: every assignment makes the
   * IDE draw the item again, and an open hint does not survive that — repositories are re-read all the time.
   */
  const painted = new Map<vscode.StatusBarItem, string>();
  const paint = (item: vscode.StatusBarItem, o: { name: string; text: string; tooltip: vscode.MarkdownString; command?: string; background?: string }) => {
    const key = JSON.stringify([o.name, o.text, o.tooltip.value, o.command, o.background]);
    if (painted.get(item) === key) return;
    const fresh = !painted.has(item);
    painted.set(item, key);
    item.name = o.name;
    item.text = o.text;
    item.tooltip = o.tooltip;
    if (o.command) item.command = o.command;
    item.backgroundColor = o.background ? new vscode.ThemeColor(o.background) : undefined;
    if (fresh) item.show();
  };
  const unpaint = (item: vscode.StatusBarItem) => {
    if (painted.delete(item)) item.hide();
  };
  const updateStatus = () => {
    const repo = currentRepo();
    const repos = app.repos.repos;
    if (!repo) {
      unpaint(status);
      unpaint(syncItem);
      unpaint(changesItem);
      return;
    }
    // Branch.
    const st = repo.status;
    let text = '$(git-branch) ' + (st?.head ?? (st?.oid ? st.oid.slice(0, 8) : '…'));
    if (st && st.state !== 'none') text += ` $(warning) ${stateName(st.state)}`;
    if (app.multi) text += `  $(repo) ${repo.name}`;
    paint(status, {
      name: t('MegaGit: Branch'),
      text,
      tooltip: tooltip(
        t('click to switch or manage branches'),
        // One block, a repository per line; its name opens the branches of that repository.
        [repos.map(r => `$(repo) ${link('**' + plain(r.name) + '**', 'megagit.branches', r.id)} — ${plain(repoSummary(r))}`).join('  \n')],
        [link(t('Branches…'), 'megagit.branches'), link(t('Commit'), 'megagit.showCommit'), link(t('Show Log'), 'megagit.showLog')],
      ),
      background: st && st.state !== 'none' ? 'statusBarItem.warningBackground' : undefined,
    });
    // Commits to get / to send (all repositories together).
    const behind = repos.reduce((n, r) => n + (r.status?.behind ?? 0), 0);
    const ahead = repos.reduce((n, r) => n + (r.status?.ahead ?? 0), 0);
    if (behind || ahead) {
      paint(syncItem, {
        name: t('MegaGit: Update / Push'),
        text: [behind ? `$(arrow-down)${behind}` : '', ahead ? `$(arrow-up)${ahead}` : ''].filter(Boolean).join(' '),
        command: behind ? 'megagit.update' : 'megagit.push',
        tooltip: tooltip(
          behind ? t('click to update: get the new commits from the server') : t('click to push: send your commits to the server'),
          [
            ...(behind ? ['$(arrow-down) ' + tn(behind, '{n} commit on the server is not in your branch yet|{n} commits on the server are not in your branch yet')] : []),
            ...(ahead ? ['$(arrow-up) ' + tn(ahead, '{n} commit of yours is not on the server yet|{n} commits of yours are not on the server yet')] : []),
            ...(behind && ahead ? [t('Update first, then push.')] : []),
          ],
          [...(behind ? [link(t('Update'), 'megagit.update')] : []), ...(ahead ? [link(t('Push'), 'megagit.push')] : []), link(t('Show Log'), 'megagit.showLog')],
        ),
      });
    } else unpaint(syncItem);
    // Changed files (all repositories together).
    const files = repos.reduce((n, r) => n + (r.status?.files.length ?? 0), 0);
    const conflicts = repos.reduce((n, r) => n + (r.status?.files.filter(f => f.kind === 'conflict').length ?? 0), 0);
    paint(changesItem, {
      name: t('MegaGit: Changes'),
      text: conflicts ? `$(warning) ${conflicts}` : `$(git-commit) ${files}`,
      tooltip: tooltip(
        t('click to open the Commit view'),
        [
          conflicts
            ? tn(conflicts, '{n} file has conflicts: resolve them to continue|{n} files have conflicts: resolve them to continue')
            : files
              ? tn(files, '{n} changed file is not committed yet|{n} changed files are not committed yet')
              : t('No changed files: everything is committed.'),
        ],
        [link(t('Commit'), 'megagit.showCommit'), link(t('Show Log'), 'megagit.showLog')],
      ),
      background: conflicts ? 'statusBarItem.errorBackground' : undefined,
    });
  };
  const updateStatusSoon = debounce(() => {
    updateStatus();
    views.updateBadge();
  }, 60);
  ctx.subscriptions.push(
    status,
    syncItem,
    changesItem,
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
      if (abs && app.sandbox) host.notify('warn', t('The tutorial is open, so MegaGit works only with the practice project. Exit the tutorial to use this on your own files.'));
      else host.notify('warn', abs ? t('This file is not inside a Git repository.') : t('Open a file in the editor first.'));
      return undefined;
    }
    return { repo, abs, rel: repo.rel(abs) ?? '' };
  };

  for (const id of ACTION_COMMANDS) cmd('megagit.' + id, (repo?: number) => runAction(app, id, { repo: typeof repo === 'number' ? repo : undefined }));
  cmd('megagit.showCommit', () => views.showCommit());
  cmd('megagit.showLog', () => host.showLog());
  cmd('megagit.findCommit', () => views.showLog(undefined, undefined, true));
  cmd('megagit.branches', (repo?: number) => showBranches(app, typeof repo === 'number' ? app.repos.get(repo) : app.multi ? undefined : currentRepo()));
  cmd('megagit.guide', (topic?: string) => views.showGuide(typeof topic === 'string' ? topic : undefined));
  cmd('megagit.tutorial', (lesson?: string) => views.showTutorial(typeof lesson === 'string' ? lesson : undefined));
  cmd('megagit.tutorialExit', () => tutorial?.exit());
  // Diagnostics (not shown in the palette): what the tutorial page would ask for.
  cmd('megagit.debugTutorial', (method: string, params?: Record<string, unknown>) => tutorial?.handle(method, params ?? {}));
  cmd('megagit.refresh', () => app.repos.refreshAll(true));
  cmd('megagit.rescan', async () => {
    await discover();
    host.notify('info', t('Found repositories: {0}', app.repos.repos.length));
  });
  cmd('megagit.showOutput', () => out.show());
  // What MegaGit sees in this window, for a problem report: nothing of the files' content.
  cmd('megagit.copyDiagnostics', async () => {
    const state = await vscode.commands.executeCommand<Record<string, unknown>>('megagit.debugState');
    const report = { megagit: String((ctx.extension.packageJSON as { version?: string }).version), ide: `${vscode.env.appName} ${vscode.version}`, platform: process.platform, ...state };
    host.copy(JSON.stringify(report, null, 2));
    host.notify('info', t('Diagnostics are copied to the clipboard. They name your repositories and branches; nothing of your files is in them.'));
  });
  // Diagnostics (not shown in the palette): what MegaGit sees right now.
  cmd('megagit.debugState', async () => ({
    repos: app.repos.repos.map(r => ({ name: r.name, kind: r.info.kind, head: r.status?.head, files: r.status?.files.length, refs: r.refs.length })),
    served: views.served,
    pages: views.diagnostics(),
    tutorial: tutorial?.state(),
    sandbox: tutorial?.active ? tutorial.root : undefined,
    visible: views.anyVisible(),
    status: status.text,
    statusSync: syncItem.text + ' → ' + String(syncItem.command),
    statusChanges: changesItem.text,
    lang: config().get<string>('language'),
    sample: t('Commit and Push…'),
    hunkMarks: hunkMarks(),
    diffSides: diffSides(),
    agent: await agentDoor(),
    load: { ...app.repos.stats, busy: app.repos.repos.filter(r => app.repos.isBusy(r)).length, stale: app.repos.repos.filter(r => app.repos.isStale(r)).length },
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

  cmd('megagit.lineHistory', () => {
    const ed = vscode.window.activeTextEditor;
    const f = ed?.document.uri.scheme === 'file' ? fileOf(ed.document.uri) : undefined;
    if (!ed || !f?.rel) {
      if (!ed) host.notify('info', t('Open a file and select the lines whose history you want to see.'));
      return;
    }
    const sel = ed.selection;
    const last = !sel.isEmpty && sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line;
    return runAction(app, 'history', { repo: f.repo.id, path: f.abs, lines: [sel.start.line + 1, last + 1] });
  });
  cmd('megagit.compareWithBranch', (uri?: vscode.Uri) => {
    const f = fileOf(uri);
    if (f?.rel) return runAction(app, 'compareFileWith', { repo: f.repo.id, path: f.abs });
  });
  cmd('megagit.fileFromBranch', (uri?: vscode.Uri) => {
    const f = fileOf(uri);
    if (f?.rel) return runAction(app, 'fileFromRevision', { repo: f.repo.id, path: f.abs });
  });
  // Pages on the server of the file's own repository (the workspace may mix Azure DevOps, GitHub…).
  const onServer = (action: 'openOnServer' | 'copyServerLink') => (uri?: vscode.Uri) => {
    const f = fileOf(uri);
    if (!f) return;
    const ed = vscode.window.activeTextEditor;
    let lines: [number, number] | undefined;
    if (ed && ed.document.uri.scheme === 'file' && ed.document.uri.fsPath === f.abs) {
      const sel = ed.selection;
      // A selection that ends at the start of a line does not include that line.
      const last = !sel.isEmpty && sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line;
      if (!sel.isEmpty || action === 'copyServerLink') lines = [sel.start.line + 1, last + 1];
    }
    if (!f.rel) return runAction(app, action, { repo: f.repo.id });
    return runAction(app, action, { repo: f.repo.id, path: f.abs, lines });
  };
  cmd('megagit.openOnServer', onServer('openOnServer'));
  cmd('megagit.copyServerLink', onServer('copyServerLink'));
  cmd('megagit.createPullRequest', (repo?: number) => runAction(app, 'createPullRequest', { repo: typeof repo === 'number' ? repo : currentRepo()?.id }));
  // AI of the IDE: the commit message and the conflicts.
  cmd('megagit.generateMessage', () => {
    views.showCommit();
    return generateMessage(app).catch(e => app.fail(e));
  });
  cmd('megagit.resolveWithAgent', (repo?: number) => runAction(app, 'agentResolve', { repo: typeof repo === 'number' ? repo : undefined }));
  ctx.subscriptions.push({ dispose: stopWaiting });
  cmd('megagit.moveToNewBranch', (repo?: number) => runAction(app, 'moveToNewBranch', { repo: typeof repo === 'number' ? repo : undefined }));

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
  // Subscriptions are disposed by VS Code; the practice project of the tutorial must not outlive the window.
  closeTutorial?.();
}
