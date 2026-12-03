// The AI of the IDE MegaGit runs in. Every VS Code–based editor has its own way in:
//   VS Code      — a language model API for extensions (vscode.lm) and the chat command with a "query";
//   Cursor       — no model API (it returns no models), but the same chat command opens a new agent chat with the text in it;
//   Antigravity  — its own command that puts a prompt into the agent panel.
// Anything else gets the prompt on the clipboard.
import * as vscode from 'vscode';

/** The part of the Language Model API MegaGit uses (VS Code 1.90+; the typings here are older). */
interface ChatModel {
  id: string;
  name: string;
  family: string;
  vendor: string;
  sendRequest(messages: unknown[], options: { justification?: string }, token: vscode.CancellationToken): Thenable<{ text: AsyncIterable<string> }>;
}
interface LmApi {
  lm?: { selectChatModels(selector?: object): Thenable<ChatModel[]> };
  LanguageModelChatMessage?: { User(text: string): unknown };
}

/** How long a model may think about a commit message. */
const MODEL_TIMEOUT = 90_000;

async function models(): Promise<ChatModel[]> {
  const api = vscode as unknown as LmApi;
  if (!api.lm || !api.LanguageModelChatMessage) return [];
  try {
    return [...(await api.lm.selectChatModels())];
  } catch {
    return [];
  }
}

/**
 * Asks a language model directly. `wanted` is a part of the model's name from the settings; empty = the first one offered.
 * Resolves undefined when the IDE offers no model to extensions.
 */
export async function askModel(prompt: string, wanted: string, justification: string): Promise<string | undefined> {
  const all = await models();
  if (!all.length) return undefined;
  const w = wanted.trim().toLowerCase();
  const model = (w && all.find(m => [m.id, m.name, m.family].some(s => String(s).toLowerCase().includes(w)))) || all[0];
  const cancel = new vscode.CancellationTokenSource();
  const timer = setTimeout(() => cancel.cancel(), MODEL_TIMEOUT);
  try {
    const message = (vscode as unknown as LmApi).LanguageModelChatMessage!.User(prompt);
    const res = await model.sendRequest([message], { justification }, cancel.token);
    let text = '';
    for await (const part of res.text) text += part;
    return text;
  } finally {
    clearTimeout(timer);
    cancel.dispose();
  }
}

/** Which way into the agent chat this IDE has. */
export async function agentDoor(): Promise<'cursor' | 'antigravity' | 'vscode' | 'cursor-old' | 'none'> {
  const cmds = new Set(await vscode.commands.getCommands(true));
  const chatOpen = cmds.has('workbench.action.chat.open');
  if (cmds.has('composer.newAgentChat')) return chatOpen ? 'cursor' : 'cursor-old';
  if (cmds.has('antigravity.sendPromptToAgentPanel')) return 'antigravity';
  return chatOpen ? 'vscode' : 'none';
}

/** Puts the prompt into the agent chat for the user to read and send. Falls back to the clipboard. */
export async function sendToAgent(prompt: string): Promise<'chat' | 'clipboard'> {
  const door = await agentDoor();
  try {
    if (door === 'cursor') {
      // A new agent chat with the text in its input; Cursor never sends it by itself.
      await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt });
      return 'chat';
    }
    if (door === 'antigravity') {
      await vscode.commands.executeCommand('antigravity.sendPromptToAgentPanel', prompt);
      return 'chat';
    }
    if (door === 'vscode') {
      // isPartialQuery: the text is put into the input and waits for the user to send it.
      await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt, isPartialQuery: true, mode: 'agent' });
      return 'chat';
    }
  } catch (e) {
    console.error('MegaGit: the agent chat did not take the prompt', e);
  }
  await vscode.env.clipboard.writeText(prompt);
  // Older Cursor: at least open an empty agent chat to paste into.
  if (door === 'cursor-old') void vscode.commands.executeCommand('composer.newAgentChat').then(undefined, () => undefined);
  return 'clipboard';
}
