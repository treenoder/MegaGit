// Chapter "Working with a server": push, fetch and update, rejected push.
// The "server" is a bare repository inside the sandbox; a scripted teammate pushes to it.
import { t } from '../../i18n';
import { Lesson } from '../lesson';
import { MARIA, TOM } from '../sandbox';
import { INDEX, MENU, btn, edit, seed } from './project';

const TEA = MENU + 'Green tea     2.00\n';

export function team(): Lesson[] {
  return [
    {
      id: 'push',
      chapter: 'team',
      title: t('Send commits to the server (Push)'),
      intro: t('Commits live only on your computer until you **push** them to the server (GitHub, GitLab…) — for teammates to get, and as a backup. In this sandbox the "server" is simply a folder next to the project.'),
      op: 'push',
      setup: async sb => {
        await seed(sb);
        await sb.addServer();
        await sb.commit('Add a tea section', { 'menu.txt': TEA });
        await sb.commit('Add iced tea', { 'menu.txt': TEA + 'Iced tea      2.50\n' });
      },
      steps: [
        {
          text: t('Look at the repository line in the Commit view: next to the branch name an arrow ↑ with a number shows the commits that exist only on your computer. How many are there?'),
          buttons: [btn.commit()],
          quiz: { options: ['1', '2', '3'], answer: 1 },
        },
        {
          text: t('Press **Push** (the arrow-up button in the Commit view toolbar). The preview lists the commits that will be uploaded — confirm it.'),
          check: async ({ sb }) => (await sb.serverHead()) === (await sb.head()),
          solve: async ({ sb }) => void (await sb.run(['push', '-q', 'origin', 'main'])),
        },
      ],
      outro: t('The counter is gone: the server has everything you have. A common habit is to push whenever a piece of work is finished.'),
    },
    {
      id: 'update',
      chapter: 'team',
      title: t('Get the commits of teammates (Fetch, Update)'),
      intro: t('Teammates push too. **Fetch** only asks the server what is new; **Update** also brings those commits into your branch and your files.'),
      op: 'updateMerge',
      setup: async sb => {
        await seed(sb);
        await sb.addServer();
        await sb.mateCommit('Add seasonal drinks', { 'menu.txt': MENU + 'Pumpkin Latte 4.50\n' }, MARIA);
        const tip = await sb.mateCommit('Mention the opening hours', { 'index.html': edit(INDEX, '  </body>', '    <p>Open daily 8:00-20:00.</p>\n  </body>') }, MARIA);
        return { tip };
      },
      steps: [
        {
          text: t('Maria has pushed two commits, but your computer does not know yet. Press **Fetch** (the cloud button in the Commit view toolbar).'),
          hint: t('Fetch never touches your files or your branch: it is always safe.'),
          buttons: [btn.commit()],
          check: async ({ sb, vars }) => (await sb.rev('refs/remotes/origin/main')) === vars.tip,
          solve: async ({ sb }) => void (await sb.run(['fetch', '-q', 'origin'])),
        },
        {
          text: t('An arrow ↓2 appeared: the server has two commits you lack, and your files are still the old ones. Press **Update** (the arrow-down button) and confirm.'),
          check: async ({ sb, vars }) => sb.within(vars.tip, 'HEAD'),
          solve: async ({ sb }) => {
            await sb.run(['fetch', '-q', 'origin']);
            await sb.run(['merge', '-q', '--ff-only', 'origin/main']);
          },
        },
      ],
      outro: t('Update is Fetch plus bringing the news into your branch. A good habit: update before you start working and before you push.'),
    },
    {
      id: 'rejected',
      chapter: 'team',
      title: t('Push rejected? Update first'),
      intro: t('When a teammate pushed before you, the server refuses your push: it would throw their commits away. The cure is always the same — **Update, then Push again**.'),
      op: 'updateMerge',
      setup: async sb => {
        await seed(sb);
        await sb.addServer();
        const tip = await sb.mateCommit('Make the page title friendlier', { 'index.html': edit(INDEX, '<h1>Bean There Coffee</h1>', '<h1>Welcome to Bean There Coffee</h1>') }, TOM);
        await sb.commit('Add a tea section', { 'menu.txt': TEA });
        return { tip };
      },
      steps: [
        {
          text: t('You have one commit to send. Press **Push** and confirm — the server will reject it, because Tom pushed first.'),
          hint: t('A rejected push changes nothing, neither here nor on the server.'),
          buttons: [btn.commit()],
          signal: 'fail:rejected',
        },
        {
          text: t('Press **Update** and confirm: Tom\'s commit is downloaded and joined with yours.'),
          check: async ({ sb, vars }) => (await sb.within(vars.tip, 'HEAD')) && (await sb.count(`${vars.tip}..HEAD`)) > 0,
          solve: async ({ sb }) => {
            await sb.run(['fetch', '-q', 'origin']);
            await sb.run(['merge', '-q', '--no-edit', 'origin/main']);
          },
        },
        {
          text: t('Now **Push** again — this time the server accepts.'),
          check: async ({ sb, vars }) => (await sb.serverHead()) === (await sb.head()) && (await sb.within(vars.tip, 'HEAD')),
          solve: async ({ sb }) => void (await sb.run(['push', '-q', 'origin', 'main'])),
        },
      ],
      outro: t('The rejection message has an **Update and Push Again** button that does both steps at once. Never answer a rejection with a force push on a shared branch.'),
    },
  ];
}
