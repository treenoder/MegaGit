// Lets Git ask for a user name / password / key passphrase through the editor's input box
// when no credential helper answers. Without this, Git would fail (there is no terminal to ask in).
import { chmodSync } from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { t } from '../core/i18n';
import { SERVER_NAMES, signInServer } from '../core/weblinks';

const kinds = (): Record<string, string> => vscode.workspace.getConfiguration('megagit').get<Record<string, string>>('servers') ?? {};

export function startAskpass(ctx: vscode.ExtensionContext): Record<string, string> {
  const id = `megagit-askpass-${process.pid}-${Date.now().toString(36)}`;
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${id}` : path.join(os.tmpdir(), id + '.sock');
  const server = net.createServer(socket => {
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', async chunk => {
      data += chunk;
      if (!data.includes('\n')) return;
      let prompt = '';
      try {
        prompt = (JSON.parse(data) as { prompt: string }).prompt ?? '';
      } catch {
        /* empty prompt */
      }
      let value: string | undefined;
      if (/\(yes\/no/i.test(prompt)) {
        // SSH asks whether to trust a server it sees for the first time.
        const yes = t('Yes, trust this server');
        const choice = await vscode.window.showWarningMessage(prompt, { modal: true }, yes);
        value = choice === yes ? 'yes' : 'no';
      } else {
        // Say what exactly this server expects: a token instead of the account password, and where to get it.
        const server = signInServer(prompt, kinds());
        const advice = !server ? ''
          : server.kind === 'azure'
            ? server.secret
              ? t('Azure DevOps: paste a Personal Access Token, not your account password. Create it in Azure DevOps under User settings → Personal access tokens (scope "Code: Read & write").')
              : t('Azure DevOps: any name works here (your email, for example). The next question is for the access token.')
            : server.secret && server.kind !== 'other'
              ? t('{0}: paste a Personal Access Token, not your account password. Create it in the account settings on {1}.', SERVER_NAMES[server.kind], server.host)
              : '';
        value = await vscode.window.showInputBox({
          title: t('Git needs your sign-in details'),
          prompt: advice ? `${prompt.trim()}  —  ${advice}` : prompt,
          password: /pass(word|phrase)|token/i.test(prompt),
          ignoreFocusOut: true,
        });
      }
      socket.end(JSON.stringify({ value }));
    });
    socket.on('error', () => undefined);
  });
  server.on('error', e => console.error('MegaGit askpass:', e));
  server.listen(pipe);
  ctx.subscriptions.push({ dispose: () => server.close() });

  const script = path.join(ctx.extensionPath, 'dist', 'askpass.sh');
  try {
    chmodSync(script, 0o755);
  } catch {
    /* read-only install: the script may already be executable */
  }
  const env: Record<string, string> = {
    GIT_ASKPASS: script,
    MEGAGIT_NODE: process.execPath,
    MEGAGIT_ASKPASS_MAIN: path.join(ctx.extensionPath, 'dist', 'askpass-main.js'),
    MEGAGIT_ASKPASS_PIPE: pipe,
  };
  // OpenSSH can run a shell script as askpass on Linux and macOS (on Windows it uses its own prompts or the agent).
  if (process.platform !== 'win32') {
    env.SSH_ASKPASS = script;
    env.SSH_ASKPASS_REQUIRE = 'prefer';
  }
  return env;
}
