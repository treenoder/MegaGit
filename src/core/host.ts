// The Host interface isolates the core (git logic, operations, view backends) from the IDE.
// The VS Code extension implements it with the vscode API; the dev harness implements it for a plain browser.
import { LogFilter } from './git/types';

export type Danger = 0 | 1 | 2; // 0 = safe, 1 = changes history or needs care, 2 = can lose work

export interface Fact {
  kind: 'ok' | 'info' | 'warn' | 'danger';
  text: string;
  /** Extra lines shown as a sub-list (e.g. commit subjects). */
  items?: string[];
}

export interface Zones {
  work?: string[];
  stage?: string[];
  local?: string[];
  remote?: string[];
  stash?: string[];
}

/**
 * Before/after picture.
 * graph: mini commit graphs written in a compact notation, see web/diagram.ts.
 * zones: where the changes live (working folder / selected for commit / local history / server).
 */
export type Diagram =
  | { type: 'graph'; before: string; after: string; note?: string }
  | { type: 'zones'; before: Zones; after: Zones; note?: string };

export interface FieldOption {
  value: string;
  label: string;
  hint?: string;
  danger?: boolean;
}

export interface Field {
  id: string;
  type: 'text' | 'textarea' | 'checkbox' | 'radio' | 'select';
  label: string;
  value: string | boolean;
  options?: FieldOption[];
  placeholder?: string;
  hint?: string;
  /** Validation rule. */
  check?: 'branch' | 'tag' | 'required';
  /** Names that are already used (for 'branch'/'tag' checks). */
  taken?: string[];
}

export interface Variant {
  facts?: Fact[];
  diagram?: Diagram;
  command?: string;
  danger?: Danger;
  confirm?: string;
}

export interface CheckList {
  title: string;
  items: { id: string; label: string; desc?: string; checked: boolean; disabled?: boolean; sub?: string[]; warn?: string }[];
}

/** A commit in the list of an interactive rebase. */
export interface TodoItem {
  /** Full hash. */
  id: string;
  /** Subject line. */
  label: string;
  desc?: string;
  /** Full commit message. */
  message: string;
  /** Already on the server: rewriting it needs a force push. */
  pushed?: boolean;
}

/** Commits that can be reordered, joined, reworded or removed in one go. Newest first, like in the Log. */
export interface TodoList {
  title: string;
  items: TodoItem[];
}

export type TodoAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';

export interface TodoStep {
  id: string;
  action: TodoAction;
  /** New message for 'reword'. */
  message?: string;
}

/** One file of a PatchPreview. */
export interface PatchFile {
  path: string;
  /** '@' starts a block of changes: its text is the line number where the block begins in the file. */
  lines: { sign: '+' | '-' | ' ' | '@'; text: string }[];
  /** Lines left out to keep the preview short. */
  more: number;
  binary?: boolean;
  added?: boolean;
  deleted?: boolean;
  /** The old name of a renamed file. */
  from?: string;
}

/** The text of the changes an operation is about: removed and added lines, file by file. */
export interface PatchPreview {
  title: string;
  files: PatchFile[];
  /** Files left out. */
  more: number;
}

export interface DialogSpec {
  /** Operation id (see ops/catalog.ts): used for "don't show again" and the guide link. */
  op: string;
  title: string;
  danger: Danger;
  /** Plain-language explanation. Supports **bold** and `code`. */
  intro: string;
  facts?: Fact[];
  diagram?: Diagram;
  fields?: Field[];
  /** Parts of the dialog that depend on the value of one field. */
  variants?: { field: string; cases: Record<string, Variant> };
  list?: CheckList;
  todo?: TodoList;
  /** The lines the operation is about (what a rollback deletes), shown as a diff. */
  patch?: PatchPreview;
  /** The git command(s) that will run, shown for learning. */
  command?: string;
  /** How to undo the operation. */
  undo?: string;
  confirm: string;
  /** The dialog collects required input and cannot be skipped by guidance settings. */
  required?: boolean;
}

export interface DialogResult {
  values: Record<string, string | boolean>;
  checked: string[];
  /** The edited list of `spec.todo`, in the order shown (newest first). */
  todo?: TodoStep[];
  dontShowAgain?: boolean;
}

export interface PickItem<T> {
  label: string;
  description?: string;
  detail?: string;
  /** Codicon name without the `codicon-` prefix. */
  icon?: string;
  value?: T;
  separator?: boolean;
}

export type RevSide = { ref: string } | 'working' | 'empty';

export interface DiffRequest {
  /** Repository root. */
  repo: string;
  path: string;
  /** Path on the left side when the file was renamed. */
  orig?: string;
  left: RevSide;
  right: RevSide;
  /** Title of the tab; made of the file name and the names of the sides when not given (see core/sides.ts). */
  title?: string;
  /** Two versions side by side rather than a "before" and an "after": "↔" in the title, no "Before" / "After" in the notes. */
  compare?: boolean;
  /** What a side is, for the note drawn inside it ("Before commit 1a2b3c4d"); worked out from `left` / `right` when not given. */
  names?: { left?: string; right?: string };
  /** Keep the tab open instead of reusing the preview tab. */
  pin?: boolean;
}

export interface NotifyAction {
  label: string;
  run: () => void | Promise<unknown>;
}

export interface Host {
  notify(kind: 'info' | 'warn' | 'error', text: string, actions?: NotifyAction[], detail?: string): void;
  /** Native modal yes/no question. */
  confirm(text: string, detail: string, okLabel: string): Promise<boolean>;
  /** Rich preview dialog with before/after picture. Resolves undefined when cancelled. */
  dialog(spec: DialogSpec): Promise<DialogResult | undefined>;
  pick<T>(items: PickItem<T>[], opts: { title?: string; placeholder?: string }): Promise<T | undefined>;
  input(opts: { title: string; prompt?: string; value?: string; placeholder?: string; password?: boolean; validate?: (v: string) => string | undefined }): Promise<string | undefined>;
  progress<T>(title: string, task: () => Promise<T>): Promise<T>;
  openDiff(req: DiffRequest): void;
  /** Opens several diffs at once (multi-file diff editor). */
  openChanges(title: string, reqs: DiffRequest[]): void;
  openFile(abs: string, pin?: boolean): void;
  /** Opens the 3-way merge editor for a conflicted file. */
  openMerge(repoRoot: string, relPath: string, ours: string, theirs: string): void;
  copy(text: string): void;
  /** Opens a web address in the browser. */
  openExternal(url: string): void;
  /** Opens a folder as a project, in a new window when asked. */
  openFolder(abs: string, newWindow: boolean): void;
  showLog(filter?: LogFilter, select?: { repo: number; hash: string }): void;
  showCommitView(): void;
  showGuide(topic?: string): void;
  /** Saves text to a file chosen by the user. */
  saveFile(defaultName: string, content: string): Promise<void>;
  /** Absolute path of the file in the active editor, if any. */
  activeFile(): string | undefined;
  getState<T>(key: string, def: T): T;
  setState(key: string, value: unknown): void;
  setting<T>(key: string): T;
  setSetting(key: string, value: unknown): void;
  /** Moves files to the OS trash. */
  trash(paths: string[]): Promise<void>;
  /**
   * Asks a language model of the IDE directly and returns its answer.
   * Resolves undefined when this IDE gives extensions no model (then only the agent chat is left).
   */
  askModel(prompt: string): Promise<string | undefined>;
  /**
   * Puts a prompt into the chat of the IDE's AI agent; the user reads it and sends it.
   * 'chat': it is in the chat input. 'clipboard': this IDE has no way in, the prompt was copied for pasting.
   */
  sendToAgent(prompt: string): Promise<'chat' | 'clipboard'>;
}
