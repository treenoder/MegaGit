// Entry point of every MegaGit webview. One bundle; the view is chosen by <body data-view>.
import { setLang, t } from '../core/i18n';
import { mountCommit } from './commit';
import { mountDialogHost, mountGuide } from './guide';
import { mountLog } from './log';
import { RpcError, call } from './rpc';
import { mountTutorial } from './tutorial';

setLang(document.body.dataset.lang ?? 'en');
const root = document.getElementById('app')!;

/**
 * Something went wrong in the page itself. An empty view tells the user nothing: the fault is written to the log of
 * the extension and shown here, with a way to load the page again.
 */
let told = false;
function fault(where: string, e: unknown): void {
  const text = e instanceof Error ? e.stack || e.message : String(e);
  void call('pageError', { where, text: text.slice(0, 4000) }).catch(() => undefined);
  if (told) return;
  told = true;
  const box = document.createElement('div');
  box.className = 'page-error';
  const title = document.createElement('b');
  title.textContent = t('MegaGit could not draw this view.');
  const what = document.createElement('div');
  what.className = 'page-error-text';
  what.textContent = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  const more = document.createElement('div');
  more.textContent = t('The details are in the log: menu "…" of this view → Show Git Command Log.');
  const again = document.createElement('button');
  again.className = 'btn';
  again.textContent = t('Load Again');
  again.addEventListener('click', () => void call('reloadPage').catch(() => undefined));
  box.append(title, what, more, again);
  document.body.prepend(box);
}
window.addEventListener('error', e => fault('error', e.error ?? e.message));
window.addEventListener('unhandledrejection', e => {
  // A request the backend refused is reported by the backend itself.
  if (!(e.reason instanceof RpcError)) fault('promise', e.reason);
});

root.textContent = ''; // the "Loading" shown while this script was loading
try {
  switch (document.body.dataset.view) {
    case 'log':
      mountLog(root);
      break;
    case 'commit':
      mountCommit(root);
      break;
    case 'guide':
      mountGuide(root);
      break;
    case 'dialog':
      mountDialogHost(root);
      break;
    case 'tutorial':
      mountTutorial(root);
      break;
  }
} catch (e) {
  fault('mount', e);
}
