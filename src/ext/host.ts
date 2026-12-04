// Implementation of the core Host interface with the VS Code API.
import * as vscode from 'vscode';
import { LogFilter } from '../core/git/types';
import { DialogResult, DialogSpec, DiffRequest, Host, NotifyAction, PickItem } from '../core/host';
import { t } from '../core/i18n';
import { askModel, sendToAgent } from './agent';
import { DiffNames, diffNames } from '../core/sides';
import { SCHEME, revUri, sideUri, uriSide } from './content';
import type { Views } from './webviews';

/** State that follows the user everywhere; everything else is kept per workspace. */
const GLOBAL_STATE = new Set(['welcomed', 'skipPreview', 'tutorial.done', 'tutorial.last']);

export class VsHost implements Host {
  views!: Views;

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly out: vscode.OutputChannel,
  ) {}

  notify(kind: 'info' | 'warn' | 'error', text: string, actions: NotifyAction[] = [], detail?: string): void {
    const labels = actions.map(a => a.label);
    const details = t('Show Details');
    if (detail) labels.push(details);
    const show = kind === 'info' ? vscode.window.showInformationMessage : kind === 'warn' ? vscode.window.showWarningMessage : vscode.window.showErrorMessage;
    void show(text, ...labels).then(choice => {
      if (!choice) return;
      if (choice === details && detail) {
        this.out.appendLine('\n' + text + '\n' + detail + '\n');
        this.out.show(true);
        return;
      }
      void actions.find(a => a.label === choice)?.run();
    });
  }

  async confirm(text: string, detail: string, okLabel: string): Promise<boolean> {
    return (await vscode.window.showWarningMessage(text, { modal: true, detail }, okLabel)) === okLabel;
  }

  dialog(spec: DialogSpec): Promise<DialogResult | undefined> {
    return this.views.dialogs.show(spec);
  }

  pick<T>(items: PickItem<T>[], opts: { title?: string; placeholder?: string }): Promise<T | undefined> {
    return new Promise(resolve => {
      const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { value?: T }>();
      qp.title = opts.title;
      qp.placeholder = opts.placeholder;
      qp.matchOnDescription = true;
      qp.matchOnDetail = true;
      qp.items = items.map(it =>
        it.separator
          ? { label: it.label, kind: vscode.QuickPickItemKind.Separator }
          : { label: (it.icon ? `$(${it.icon}) ` : '') + it.label, description: it.description, detail: it.detail, value: it.value },
      );
      let done = false;
      qp.onDidAccept(() => {
        done = true;
        const sel = qp.selectedItems[0];
        qp.hide();
        resolve(sel?.value);
      });
      qp.onDidHide(() => {
        qp.dispose();
        if (!done) resolve(undefined);
      });
      qp.show();
    });
  }

  async input(opts: { title: string; prompt?: string; value?: string; placeholder?: string; password?: boolean; validate?: (v: string) => string | undefined }): Promise<string | undefined> {
    return vscode.window.showInputBox({
      title: opts.title,
      prompt: opts.prompt,
      value: opts.value,
      placeHolder: opts.placeholder,
      password: opts.password,
      ignoreFocusOut: true,
      validateInput: opts.validate ? v => opts.validate!(v) : undefined,
    });
  }

  progress<T>(title: string, task: () => Promise<T>): Promise<T> {
    return Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'MegaGit: ' + title }, task));
  }

  private uris(req: DiffRequest): [vscode.Uri, vscode.Uri] {
    return [sideUri(req.repo, req.orig ?? req.path, req.left), sideUri(req.repo, req.path, req.right)];
  }

  /** What the sides of the diffs opened here are, by the pair of their documents. */
  private readonly named = new Map<string, DiffNames>();

  private remember(left: vscode.Uri, right: vscode.Uri, names: DiffNames): void {
    const key = left.toString() + '\n' + right.toString();
    this.named.delete(key);
    this.named.set(key, names);
    // The oldest go first: a diff that is still open after hundreds of others gets the plain names again.
    if (this.named.size > 400) this.named.delete(this.named.keys().next().value as string);
  }

  /** The notes for the two sides of a diff editor; undefined when it is not a diff of MegaGit. */
  sideNotes(original: vscode.Uri, modified: vscode.Uri): DiffNames | undefined {
    if (original.scheme !== SCHEME) return undefined;
    const known = this.named.get(original.toString() + '\n' + modified.toString());
    if (known) return known;
    // A diff that the IDE opened again after a restart: its sides are told from its documents.
    const left = uriSide(original);
    const right = uriSide(modified);
    return left && right ? diffNames({ repo: '', path: modified.path, left, right }) : undefined;
  }

  openDiff(req: DiffRequest): void {
    const [left, right] = this.uris(req);
    const names = diffNames(req);
    this.remember(left, right, names);
    void vscode.commands.executeCommand('vscode.diff', left, right, names.title, { preview: !req.pin, preserveFocus: !req.pin, viewColumn: this.views.columnBesideTutorial() });
  }

  openChanges(title: string, reqs: DiffRequest[]): void {
    if (reqs.length === 1) return this.openDiff({ ...reqs[0], pin: true });
    const resources = reqs.map(r => {
      const [left, right] = this.uris(r);
      return [vscode.Uri.file(r.repo + '/' + r.path), left, right];
    });
    // The multi-file diff editor exists in VS Code 1.86+; older versions get a list to choose from.
    vscode.commands.executeCommand('vscode.changes', title, resources).then(undefined, async () => {
      const choice = await this.pick(reqs.map(r => ({ label: r.path, icon: 'diff', value: r })), { title, placeholder: t('Choose a file to compare') });
      if (choice) this.openDiff({ ...choice, pin: true });
    });
  }

  openFile(abs: string, pin?: boolean): void {
    vscode.window.showTextDocument(vscode.Uri.file(abs), { preview: !pin, preserveFocus: !pin, viewColumn: this.views.columnBesideTutorial() }).then(undefined, () => {
      void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(abs));
    });
  }

  openMerge(repoRoot: string, relPath: string, ours: string, theirs: string): void {
    const output = vscode.Uri.file(repoRoot + '/' + relPath);
    const args = {
      base: revUri(repoRoot, relPath, ':1'),
      input1: { uri: revUri(repoRoot, relPath, ':2'), title: t('Yours'), description: ours },
      input2: { uri: revUri(repoRoot, relPath, ':3'), title: t('Theirs'), description: theirs },
      output,
    };
    // The 3-way merge editor; if this IDE does not have it, the file opens with inline conflict markers.
    vscode.commands.executeCommand('_open.mergeEditor', args).then(undefined, () => this.openFile(output.fsPath, true));
  }

  copy(text: string): void {
    void vscode.env.clipboard.writeText(text);
    vscode.window.setStatusBarMessage('$(clippy) ' + t('Copied to clipboard'), 2500);
  }

  openExternal(url: string): void {
    if (/^https?:\/\//i.test(url)) void vscode.env.openExternal(vscode.Uri.parse(url, true));
  }

  openFolder(abs: string, newWindow: boolean): void {
    void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(abs), { forceNewWindow: newWindow });
  }

  showLog(filter?: LogFilter, select?: { repo: number; hash: string }): void {
    this.views.showLog(filter, select);
  }
  showCommitView(): void {
    this.views.showCommit();
  }
  showGuide(topic?: string): void {
    this.views.showGuide(topic);
  }

  async saveFile(defaultName: string, content: string): Promise<void> {
    const base = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri = await vscode.window.showSaveDialog({ defaultUri: base ? vscode.Uri.joinPath(base, defaultName) : vscode.Uri.file(defaultName) });
    if (!uri) return;
    await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
    this.notify('info', t('Saved: {0}', uri.fsPath));
  }

  activeFile(): string | undefined {
    const uri = vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? uri.fsPath : undefined;
  }

  private memento(key: string): vscode.Memento {
    return GLOBAL_STATE.has(key) ? this.ctx.globalState : this.ctx.workspaceState;
  }
  getState<T>(key: string, def: T): T {
    return this.memento(key).get<T>('megagit.' + key, def);
  }
  setState(key: string, value: unknown): void {
    void this.memento(key).update('megagit.' + key, value);
  }

  setting<T>(key: string): T {
    return vscode.workspace.getConfiguration('megagit').get<T>(key) as T;
  }
  setSetting(key: string, value: unknown): void {
    void vscode.workspace.getConfiguration('megagit').update(key, value, vscode.ConfigurationTarget.Global);
  }

  askModel(prompt: string): Promise<string | undefined> {
    return askModel(prompt, this.setting<string>('ai.model') || '', t('MegaGit sends the changes you are about to commit to write a commit message for them.'));
  }
  sendToAgent(prompt: string): Promise<'chat' | 'clipboard'> {
    return sendToAgent(prompt);
  }

  async trash(paths: string[]): Promise<void> {
    for (const p of paths) {
      const uri = vscode.Uri.file(p);
      try {
        await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: true });
      } catch {
        await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
      }
    }
  }
}
