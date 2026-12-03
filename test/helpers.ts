import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { App } from '../src/core/app';
import { Git } from '../src/core/git/exec';
import { Repo } from '../src/core/git/repo';
import { DialogResult, DialogSpec, DiffRequest, Host, NotifyAction, PickItem, TodoItem, TodoStep } from '../src/core/host';

export const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'megagit-test-'));
const globalConfig = path.join(tmpRoot, 'gitconfig');
writeFileSync(globalConfig, '[user]\n\tname = Test User\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');

export const gitEnv: Record<string, string> = {
  GIT_CONFIG_GLOBAL: globalConfig,
  GIT_CONFIG_NOSYSTEM: '1',
};

let seq = 0;
let clock = 1700000000;

/** Runs git synchronously in a test repository. Every commit gets a distinct, increasing timestamp. */
export function sh(cwd: string, ...args: string[]): string {
  clock += 60;
  const date = `${clock} +0000`;
  return execFileSync('git', args, { cwd, env: { ...process.env, ...gitEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: 'utf8' }).trim();
}

export function write(cwd: string, file: string, content: string): void {
  const p = path.join(cwd, file);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
}

export function commitFile(cwd: string, file: string, content: string, message: string): string {
  write(cwd, file, content);
  sh(cwd, 'add', '--', file);
  sh(cwd, 'commit', '-m', message);
  return sh(cwd, 'rev-parse', 'HEAD');
}

export function makeDir(name?: string): string {
  const dir = path.join(tmpRoot, `${name ?? 'repo'}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function initRepo(name?: string): string {
  const dir = makeDir(name);
  sh(dir, 'init', '-q', '-b', 'main');
  return dir;
}

export class MockHost implements Host {
  notes: { kind: string; text: string; actions: NotifyAction[] }[] = [];
  dialogs: DialogSpec[] = [];
  /** Values to answer dialogs with, by operation id. `false` cancels the dialog. */
  answers: Record<string, Record<string, string | boolean> | false> = {};
  /** Answers for pick(): functions choosing from items, consumed in order. */
  picks: ((items: PickItem<unknown>[]) => unknown)[] = [];
  inputs: string[] = [];
  /** Edits the list of an interactive rebase (items come newest first). */
  todo?: (items: TodoItem[]) => TodoStep[];
  settings: Record<string, unknown> = { guidance: 'full', updateMethod: 'merge', untrackedFiles: 'all' };
  state = new Map<string, unknown>();
  diffs: DiffRequest[] = [];
  trashed: string[] = [];

  notify(kind: 'info' | 'warn' | 'error', text: string, actions: NotifyAction[] = []): void {
    this.notes.push({ kind, text, actions });
  }
  async confirm(): Promise<boolean> {
    return true;
  }
  async dialog(spec: DialogSpec): Promise<DialogResult | undefined> {
    this.dialogs.push(spec);
    const answer = this.answers[spec.op];
    if (answer === false) return undefined;
    const values: Record<string, string | boolean> = {};
    for (const f of spec.fields ?? []) values[f.id] = f.value;
    const todo = spec.todo ? this.todo?.(spec.todo.items) ?? spec.todo.items.map(i => ({ id: i.id, action: 'pick' as const })) : undefined;
    return { values: { ...values, ...answer }, checked: spec.list?.items.filter(i => i.checked).map(i => i.id) ?? [], todo };
  }
  async pick<T>(items: PickItem<T>[]): Promise<T | undefined> {
    const fn = this.picks.shift();
    return fn ? (fn(items as PickItem<unknown>[]) as T) : undefined;
  }
  async input(): Promise<string | undefined> {
    return this.inputs.shift();
  }
  progress<T>(_title: string, task: () => Promise<T>): Promise<T> {
    return task();
  }
  openDiff(req: DiffRequest): void {
    this.diffs.push(req);
  }
  openChanges(_title: string, reqs: DiffRequest[]): void {
    this.diffs.push(...reqs);
  }
  openFile(): void {}
  openMerge(): void {}
  copied: string[] = [];
  opened: string[] = [];
  copy(text: string): void {
    this.copied.push(text);
  }
  openExternal(url: string): void {
    this.opened.push(url);
  }
  folders: string[] = [];
  openFolder(abs: string): void {
    this.folders.push(abs);
  }
  showLog(): void {}
  showCommitView(): void {}
  showGuide(): void {}
  async saveFile(): Promise<void> {}
  activeFile(): string | undefined {
    return undefined;
  }
  getState<T>(key: string, def: T): T {
    return (this.state.get(key) as T) ?? def;
  }
  setState(key: string, value: unknown): void {
    this.state.set(key, value);
  }
  setting<T>(key: string): T {
    return this.settings[key] as T;
  }
  setSetting(key: string, value: unknown): void {
    this.settings[key] = value;
  }
  /** What the IDE's language model answers; undefined = this IDE has no model for extensions. */
  model?: (prompt: string) => string;
  /** Prompts put into the agent chat. */
  agent: string[] = [];
  async askModel(prompt: string): Promise<string | undefined> {
    return this.model?.(prompt);
  }
  async sendToAgent(prompt: string): Promise<'chat' | 'clipboard'> {
    this.agent.push(prompt);
    return 'chat';
  }
  async trash(paths: string[]): Promise<void> {
    this.trashed.push(...paths);
    const fs = await import('fs');
    for (const p of paths) fs.rmSync(p, { recursive: true, force: true });
  }
  last(): string {
    return this.notes[this.notes.length - 1]?.text ?? '';
  }
  errors(): string[] {
    return this.notes.filter(n => n.kind !== 'info').map(n => n.text);
  }
}

export async function makeApp(...folders: string[]): Promise<{ app: App; host: MockHost; repo: Repo }> {
  const git = new Git('git');
  git.env = gitEnv;
  const host = new MockHost();
  const app = new App(git, host);
  app.tools.editor = path.join(__dirname, '..', 'git-editor.js');
  await app.repos.discover(folders, 3);
  return { app, host, repo: app.repos.repos[0] };
}
