// Entry point of every MegaGit webview. One bundle; the view is chosen by <body data-view>.
import { setLang } from '../core/i18n';
import { mountCommit } from './commit';
import { mountDialogHost, mountGuide } from './guide';
import { mountLog } from './log';
import { mountTutorial } from './tutorial';

setLang(document.body.dataset.lang ?? 'en');
const root = document.getElementById('app')!;
root.textContent = ''; // the spinner shown while this script was loading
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
