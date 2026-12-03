// Work with the AI of the IDE MegaGit is installed in: commit messages and conflict resolution.
// What is possible depends on the IDE. Some give extensions a language model to ask directly (VS Code);
// others only an agent chat where a prompt can be put for the user to send (Cursor). Both ways are covered:
// the model answers with the message itself, the agent is asked to save the message to a file MegaGit waits for.
import { promises as fs } from 'fs';
import * as path from 'path';
import { App } from './app';
import { Repo } from './git/repo';
import { FileChange } from './git/types';
import { getLang, t } from './i18n';
import { conflictSides } from './ops/files';

/** Rules used while the setting `megagit.ai.commitMessagePrompt` is empty. The same text is its default in package.json. */
export const DEFAULT_COMMIT_RULES = [
  'Write in the same language and style as the recent commit messages of this repository.',
  'First line: a short summary of what changed and why, up to 72 characters, imperative mood, no period at the end.',
  'If the change needs explaining, add an empty line and a short body: what was wrong or missing and what the change does about it. Wrap lines at 72 characters.',
  'Do not list file names and do not retell the diff line by line.',
].join('\n');

/** The agent saves the message here (in the root of the repository); the file is hidden from Git and removed once read. */
export const MESSAGE_FILE = 'megagit-commit-message.txt';

/** Characters of diff sent to a model: per file and in total. */
const MAX_FILE = 6000;
const MAX_DIFF = 48000;

interface Target {
  repo: Repo;
  /** Only the ticked changes go into the commit; false: nothing is ticked, so all changes do. */
  staged: boolean;
}

/** Repositories whose changes the next commit takes — the same choice the Commit button makes. */
function targets(app: App): Target[] {
  const changed = app.repos.repos.filter(r => r.status?.files.some(f => f.kind !== 'conflict'));
  const ticked = changed.filter(r => r.status!.files.some(f => f.kind === 'tracked' && f.x !== '.'));
  return ticked.length ? ticked.map(repo => ({ repo, staged: true })) : changed.map(repo => ({ repo, staged: false }));
}

/** Cuts a patch to size file by file, so one huge file cannot push the others out. */
export function cutDiff(patch: string, perFile = MAX_FILE, total = MAX_DIFF): string {
  const files = patch.split(/^(?=diff --git )/m).filter(Boolean);
  const out: string[] = [];
  let used = 0;
  let skipped = 0;
  for (const f of files) {
    const text = f.length > perFile ? f.slice(0, perFile).replace(/\n[^\n]*$/, '\n') + '[…the rest of this file is cut…]\n' : f;
    if (used + text.length > total) {
      skipped++;
      continue;
    }
    out.push(text);
    used += text.length;
  }
  if (skipped) out.push(`[…${skipped} more changed file(s) are not shown…]\n`);
  return out.join('');
}

/** A model's answer → a commit message: no code fences, no quotes around it, Unix line ends. */
export function cleanMessage(text: string): string {
  let s = text.replace(/\r\n?/g, '\n').trim();
  const fence = /^```[\w-]*\n([\s\S]*?)\n?```$/.exec(s);
  if (fence) s = fence[1].trim();
  if (s.length > 1 && /^["'`]/.test(s) && s.endsWith(s[0]) && !s.slice(1, -1).includes(s[0])) s = s.slice(1, -1).trim();
  return s;
}

interface RepoChanges {
  name: string;
  root: string;
  staged: boolean;
  /** Subjects of recent commits. */
  recent: string[];
  stat: string;
  patch: string;
  /** New files Git does not track yet (they have no diff). */
  untracked: string[];
}

async function changesOf({ repo, staged }: Target): Promise<RepoChanges> {
  const out = (args: string[]) =>
    repo.read(args, { quiet: true }).then(
      r => r.stdout,
      () => '',
    );
  const base = ['diff', '--no-color', '--no-ext-diff', '-M'];
  // Without a first commit there is nothing to compare the files with: `--cached` still works, `HEAD` does not.
  const range = staged ? ['--cached'] : repo.status?.oid ? ['HEAD'] : [];
  const [recent, stat, patch] = await Promise.all([out(['log', '-8', '--format=%s']), out([...base, '--stat=100', ...range]), out([...base, '-U2', ...range])]);
  return {
    name: repo.name,
    root: repo.root,
    staged,
    recent: recent.split('\n').filter(Boolean),
    stat: stat.trimEnd(),
    patch,
    untracked: staged ? [] : (repo.status?.files ?? []).filter(f => f.kind === 'untracked').map(f => f.path),
  };
}

const notes = (draft: string): string[] => (draft.trim() ? ['', 'The author already wrote these notes about the change — build on them, they matter more than your guesses:', draft.trim()] : []);
const answerLanguage = (): string[] => (getLang() === 'ru' ? ['', 'Talk to me in Russian.'] : []);

/** Prompt for a model that is asked directly: the changes are in the prompt, the answer is the message. */
export function modelPrompt(rules: string, repos: RepoChanges[], draft: string): string {
  const lines = ['You are writing a Git commit message.', '', 'Rules for the message:', rules.trim(), '', 'Reply with the commit message only: nothing before or after it, no quotes, no code fences.', ...notes(draft)];
  if (repos.length > 1) lines.push('', 'The same message will be used for the commits in all the repositories below.');
  const budget = Math.floor(MAX_DIFF / repos.length);
  for (const r of repos) {
    lines.push('', `=== Repository "${r.name}" ===`);
    if (r.recent.length) lines.push('Recent commit messages, for style and language:', ...r.recent.map(s => '- ' + s));
    lines.push('', r.staged ? 'The changes that go into the commit:' : 'The changes that go into the commit (all uncommitted changes):');
    if (r.stat) lines.push(r.stat);
    if (r.untracked.length) lines.push('New files: ' + r.untracked.slice(0, 40).join(', '));
    if (r.patch) lines.push('', cutDiff(r.patch, MAX_FILE, budget).trimEnd());
  }
  return lines.join('\n');
}

/** Prompt for an agent: it looks at the changes itself and saves the message to `file`. */
export function agentPrompt(rules: string, repos: { root: string; staged: boolean }[], draft: string, file: string): string {
  const many = repos.length > 1;
  const staged = repos[0].staged;
  const lines = ['Write a Git commit message for my changes and save it to a file. Do not commit anything.', ''];
  if (many) lines.push('Repositories (one message for the commits in all of them):', ...repos.map(r => '- ' + r.root));
  else lines.push('Repository: ' + repos[0].root);
  lines.push(
    '',
    staged
      ? `What goes into the commit: only the staged changes. Look at them with \`git diff --cached\`${many ? ' in each repository folder' : ''}; ignore changes that are not staged.`
      : `What goes into the commit: all uncommitted changes. Look at them with \`git status\` and \`git diff HEAD\`${many ? ' in each repository folder' : ''}.`,
    'For the style and language of the project look at `git log -8 --format=%s`.',
    '',
    'Rules for the message:',
    rules.trim(),
    ...notes(draft),
    '',
    'Save the message — only its text, nothing else — to this file, replacing whatever is in it:',
    file,
    '',
    'MegaGit is waiting for that file and will put the message into its commit box, where I check it and commit myself. Do not run `git commit`, do not stage or unstage anything and do not change any other file.',
    ...answerLanguage(),
  );
  return lines.join('\n');
}

/** What exactly clashed in a conflicted file, from the two status letters of Git. */
function clash(f: FileChange): string {
  switch (f.x + f.y) {
    case 'AA': return 'added on both sides';
    case 'DD': return 'deleted on both sides';
    case 'DU': return 'deleted on the upper (HEAD) side, changed on the other';
    case 'UD': return 'changed on the upper (HEAD) side, deleted on the other';
    case 'AU': return 'added on the upper (HEAD) side';
    case 'UA': return 'added on the other side';
    default: return 'changed on both sides';
  }
}

export interface ConflictRequest {
  root: string;
  /** merge / rebase / cherry-pick / revert, or 'none' (for example after unstash). */
  state: string;
  ours: string;
  theirs: string;
  files: { path: string; how: string }[];
  /** The user's own instructions from the settings. */
  extra: string;
}

/** Prompt that asks the agent to resolve conflicts and to leave the rest (staging, continuing) to the user. */
export function conflictPrompt(r: ConflictRequest): string {
  const what: Record<string, string> = {
    merge: `a merge of "${r.theirs}" into "${r.ours}"`,
    rebase: `a rebase that moves the commits of "${r.theirs}" onto "${r.ours}"`,
    'cherry-pick': `a cherry-pick of commit "${r.theirs}" onto "${r.ours}"`,
    revert: `a revert of commit "${r.theirs}"`,
  };
  const lines = [
    'Resolve the Git conflicts in my repository. Edit the files only: I will check the result and finish the operation myself.',
    '',
    'Repository: ' + r.root,
    'What is in progress: ' + (what[r.state] ?? 'an operation that stopped on conflicts') + '.',
    `In the conflict markers the upper part (after <<<<<<<, HEAD) is "${r.ours}", the lower part (before >>>>>>>) is "${r.theirs}".`,
    '',
    r.files.length === 1 ? 'Conflicted file:' : `Conflicted files (${r.files.length}):`,
    ...r.files.map(f => `- ${f.path} — ${f.how}`),
    '',
    'For every conflict work out what each side wanted to achieve (`git log --merge -p -- <file>` shows the commits that clashed) and write a result that keeps both intentions. Remove every <<<<<<<, ======= and >>>>>>> marker. Change nothing outside the conflicted places.',
    'Where the two sides contradict each other, or one side deleted the file, do not guess: leave that file as it is and ask me.',
    'Do not run `git add`, `git commit`, `git merge --continue`, `git rebase --continue` or any `--abort`. When you are done, tell me for each file what you kept from each side.',
  ];
  if (r.extra.trim()) lines.push('', 'My own rules for resolving conflicts:', r.extra.trim());
  lines.push(...answerLanguage());
  return lines.join('\n');
}

// ------------------------------------------------------------------ commit message

/** Keeps the file the agent writes out of the list of changes: a line in .git/info/exclude (local, never committed). */
async function hideFromGit(repo: Repo): Promise<void> {
  const res = await repo.read(['rev-parse', '--git-path', 'info/exclude'], { quiet: true });
  const file = path.resolve(repo.root, res.stdout.trim());
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  if (text.split(/\r?\n/).includes('/' + MESSAGE_FILE)) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text + (text && !text.endsWith('\n') ? '\n' : '') + '/' + MESSAGE_FILE + '\n');
}

let waiting: (() => void) | undefined;

/** Stops waiting for the agent's file (a new request, or the window closes). */
export function stopWaiting(): void {
  waiting?.();
}

/** Waits until the agent has saved the message, then moves it into the commit box and removes the file. */
function waitForMessage(app: App, file: string, everyMs: number, forMs: number): void {
  stopWaiting();
  const started = Date.now();
  let last = '';
  let reading = false;
  const timer = setInterval(() => {
    if (reading) return;
    if (Date.now() - started > forMs) return stopWaiting();
    reading = true;
    void (async () => {
      const text = await fs.readFile(file, 'utf8').catch(() => '');
      // Taken only when two looks in a row see the same text: the agent may still be writing.
      if (!text.trim() || text !== last) {
        last = text;
        return;
      }
      stopWaiting();
      await fs.rm(file, { force: true }).catch(() => undefined);
      app.onMessage.fire(cleanMessage(text));
      app.host.notify('info', t('The agent wrote the commit message. Check it in the Commit view before you commit.'), [{ label: t('Open Commit View'), run: () => app.host.showCommitView() }]);
    })().finally(() => (reading = false));
  }, everyMs);
  (timer as { unref?: () => void }).unref?.();
  waiting = () => {
    clearInterval(timer);
    waiting = undefined;
  };
}

async function askAgentForMessage(app: App, list: Target[], rules: string, draft: string, wait: { everyMs: number; forMs: number }): Promise<'agent' | 'clipboard'> {
  const first = list[0].repo;
  const file = path.join(first.root, MESSAGE_FILE);
  await hideFromGit(first);
  await fs.rm(file, { force: true });
  const where = await app.host.sendToAgent(agentPrompt(rules, list.map(x => ({ root: x.repo.root, staged: x.staged })), draft, file));
  waitForMessage(app, file, wait.everyMs, wait.forMs);
  app.host.notify(
    'info',
    where === 'chat'
      ? t('The request is in the agent chat: read it and send it (Enter). When the agent is done, the message appears in the commit box by itself.')
      : t('This IDE has no way to open its agent chat from an extension, so the request is copied: paste it into the agent chat (Ctrl+V) and send it. When the agent is done, the message appears in the commit box by itself.'),
  );
  return where === 'chat' ? 'agent' : 'clipboard';
}

/**
 * Writes the commit message with the AI of the IDE, following the rules from the settings.
 * 'model': the message is in the commit box. 'agent' / 'clipboard': the agent was asked, the message comes later.
 */
export async function generateMessage(app: App, draft = '', wait = { everyMs: 700, forMs: 10 * 60_000 }): Promise<'model' | 'agent' | 'clipboard' | 'none'> {
  const host = app.host;
  const list = targets(app);
  if (!list.length) {
    host.notify('info', t('There are no changes yet, so there is nothing to write a commit message about.'));
    return 'none';
  }
  const rules = (host.setting<string>('ai.commitMessagePrompt') || '').trim() || DEFAULT_COMMIT_RULES;
  const via = host.setting<string>('ai.commitMessageVia') || 'auto';
  if (via !== 'agent') {
    let answer: string | undefined;
    try {
      answer = await host.progress(t('Writing the commit message…'), async () => host.askModel(modelPrompt(rules, await Promise.all(list.map(changesOf)), draft)));
    } catch (e) {
      host.notify('error', t('The language model did not answer: {0}', e instanceof Error ? e.message : String(e)), [{ label: t('Ask the Agent Instead'), run: () => askAgentForMessage(app, list, rules, draft, wait) }]);
      return 'none';
    }
    if (answer !== undefined) {
      const message = cleanMessage(answer);
      if (!message) {
        host.notify('warn', t('The language model returned an empty answer. Try again.'));
        return 'none';
      }
      app.onMessage.fire(message);
      return 'model';
    }
    if (via === 'model') {
      host.notify('warn', t('This IDE gives extensions no language model to ask directly. The agent chat can write the message instead.'), [{ label: t('Ask the Agent Instead'), run: () => askAgentForMessage(app, list, rules, draft, wait) }]);
      return 'none';
    }
  }
  return askAgentForMessage(app, list, rules, draft, wait);
}

// ------------------------------------------------------------------ conflicts

/** Hands the conflicted files of a repository (all of them, or the given ones) to the agent of the IDE. */
export async function resolveWithAgent(app: App, repo: Repo, paths: string[] = []): Promise<void> {
  const st = repo.status;
  const files = (st?.files ?? []).filter(f => f.kind === 'conflict' && (!paths.length || paths.includes(f.path)));
  if (!st || !files.length) {
    app.host.notify('info', app.label(repo) + t('There are no conflicted files here: nothing to hand to the agent.'));
    return;
  }
  const sides = conflictSides(repo);
  const where = await app.host.sendToAgent(
    conflictPrompt({ root: repo.root, state: st.state, ours: sides.ours, theirs: sides.theirs, files: files.map(f => ({ path: f.path, how: clash(f) })), extra: app.host.setting<string>('ai.conflictPrompt') || '' }),
  );
  const after = t('When the agent is done, look through its changes, mark the files as resolved ("…" next to a file → Mark as Resolved) and press Continue. Abort still takes everything back.');
  app.host.notify(
    'info',
    app.label(repo) + (where === 'chat' ? t('The request to resolve the conflicts is in the agent chat: read it and send it (Enter).') : t('This IDE has no way to open its agent chat from an extension, so the request is copied: paste it into the agent chat (Ctrl+V) and send it.')) + ' ' + after,
    [{ label: t('How to resolve conflicts'), run: () => app.host.showGuide('conflicts') }],
  );
}
