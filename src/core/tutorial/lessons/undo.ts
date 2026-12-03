// Chapter "Undo mistakes": rollback, amend, undo commit.
import { t } from '../../i18n';
import { Lesson } from '../lesson';
import { INDEX, MENU, STYLE, btn, edit, restartHint, seed } from './project';

export function undo(): Lesson[] {
  return [
    {
      id: 'discard',
      chapter: 'undo',
      title: t('Throw away changes (Rollback)'),
      intro: t('An experiment went wrong? **Rollback** returns a file to the state of the last commit. Careful: rolled-back changes were never committed, so they are gone for good — that is why MegaGit asks first.'),
      op: 'rollback',
      setup: async sb => {
        await seed(sb);
        await sb.write('index.html', edit(INDEX, '    <p>Fresh coffee, friendly prices.</p>\n', '    <p>Fresh coffee, fri;lkj asdf qwe\n  <div><div>zzzzz\n'));
        await sb.write('style.css', edit(STYLE, '#fffaf0', '#f3e9dc'));
      },
      steps: [
        {
          text: t('Something walked over the keyboard: `index.html` is broken. Click it in the Commit view and look at the damage in the diff.'),
          buttons: [btn.commit()],
          signal: 'diff',
        },
        {
          text: t('Roll back **only** `index.html`: hover the file and press the ↶ arrow (or right-click → **Rollback…**), then confirm. The change in `style.css` is a good one — keep it.'),
          hint: restartHint(),
          check: async ({ sb }) => !(await sb.changed('index.html')) && (await sb.changed('style.css')),
          solve: async ({ sb }) => void (await sb.run(['checkout', '--', 'index.html'])),
        },
      ],
      outro: t('Rollback touches only uncommitted changes. Committed work is much harder to lose — one more reason to commit often.'),
    },
    {
      id: 'amend',
      chapter: 'undo',
      title: t('Fix the last commit (Amend)'),
      intro: t('A typo in the message? A forgotten file? While the commit is not pushed yet, **Amend** replaces it with a corrected one.'),
      op: 'amend',
      setup: async sb => {
        const parent = await seed(sb);
        const head = await sb.commit('Add opning hours', { 'index.html': edit(INDEX, '  </body>', '    <p>Open daily, see hours.txt.</p>\n  </body>') });
        await sb.write('hours.txt', 'Mon-Fri  8:00-20:00\nSat-Sun  9:00-18:00\n');
        return { parent, head };
      },
      steps: [
        {
          text: t('Your last commit `Add opning hours` has a typo in its message, and the file `hours.txt` was forgotten. First tick `hours.txt` in the Commit view.'),
          buttons: [btn.commit()],
          check: async ({ sb }) => (await sb.status()).some(s => s.path === 'hours.txt' && s.x === 'A'),
          solve: async ({ sb }) => void (await sb.run(['add', '--', 'hours.txt'])),
        },
        {
          text: t('Now tick **Amend** under the message box: the old message is loaded. Fix the typo (`Add opening hours`) and press **Amend Commit**.'),
          hint: t('Made a new commit instead? **Restart lesson** below brings the exercise back.'),
          check: async ({ sb, vars }) => {
            const head = await sb.head();
            return head !== vars.head && (await sb.rev('HEAD^')) === vars.parent && (await sb.filesOf('HEAD')).includes('hours.txt') && (await sb.subject('HEAD')) !== 'Add opning hours';
          },
          solve: async ({ sb }) => {
            await sb.run(['add', '--', 'hours.txt']);
            await sb.run(['commit', '-q', '--amend', '-m', 'Add opening hours']);
          },
        },
      ],
      outro: t('Amend makes a new commit in place of the old one. Do not amend commits that are already pushed: your teammates have the old one.'),
    },
    {
      id: 'undo-commit',
      chapter: 'undo',
      title: t('Undo the last commit'),
      intro: t('Committed too early, or the wrong files? **Undo Commit** removes the commit but keeps its changes in your files — ticked, ready to be corrected and committed again.'),
      op: 'undoCommit',
      setup: async sb => {
        const base = await seed(sb);
        await sb.commit('Update the menu', { 'menu.txt': edit(MENU, 'Latte         4.00', 'Latte         4.20'), 'passwords.txt': 'admin: correct-horse-battery\n' });
        return { base };
      },
      steps: [
        {
          text: t('The last commit `Update the menu` also contains `passwords.txt` — a file that must not be in history. In the Commit view press **⋯** on the repository line → **Undo Last Commit…** and confirm.'),
          buttons: [btn.commit()],
          check: async ({ sb, vars }) => (await sb.head()) === vars.base,
          solve: async ({ sb }) => void (await sb.run(['reset', '-q', '--soft', 'HEAD~1'])),
        },
        {
          text: t('The commit is gone; its changes are back and ticked. **Untick** `passwords.txt` and commit only `menu.txt`.'),
          hint: t('Committed both again? Undo once more and retry.'),
          check: async ({ sb, vars }) => (await sb.rev('HEAD^')) === vars.base && (await sb.filesOf('HEAD')).join() === 'menu.txt',
          solve: async ({ sb }) => {
            await sb.run(['add', '--', 'menu.txt']);
            await sb.run(['reset', '-q', 'HEAD', '--', 'passwords.txt']);
            await sb.run(['commit', '-q', '-m', 'Update the menu']);
          },
        },
      ],
      outro: t('Undo Commit loses nothing: it only moves the changes back to your files. Files like `passwords.txt` belong in `.gitignore`, so the mistake cannot repeat.'),
    },
  ];
}
