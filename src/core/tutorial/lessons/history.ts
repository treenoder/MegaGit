// Chapters "Fixing history" (revert, cherry-pick, squash, recover) and "Several repositories".
import { t } from '../../i18n';
import { Lesson } from '../lesson';
import { MARIA, TOM } from '../sandbox';
import { INDEX, MENU, STYLE, btn, edit, seed } from './project';

const TEA = MENU + 'Green tea     2.00\n';
const DOUBLED = `Espresso      5.00
Americano     6.00
Cappuccino    7.00
Latte         8.00
`;
const CHARSET = edit(INDEX, '  <head>\n', '  <head>\n    <meta charset="utf-8">\n');

export function history(): Lesson[] {
  return [
    {
      id: 'revert',
      chapter: 'history',
      title: t('Undo a commit that is already shared (Revert)'),
      intro: t('A bad commit is on the server already, so it must not be erased: teammates have it. **Revert** adds a new commit that does the exact opposite. History stays intact.'),
      op: 'revert',
      setup: async sb => {
        const good = await seed(sb);
        await sb.commit('Double all prices', { 'menu.txt': DOUBLED }, TOM);
        const head = await sb.commit('Mention the opening hours', { 'index.html': edit(INDEX, '  </body>', '    <p>Open daily 8:00-20:00.</p>\n  </body>') }, MARIA);
        await sb.addServer();
        return { good, head };
      },
      steps: [
        {
          text: t('Tom\'s commit **Double all prices** was a mistake, and it is not the last one. Find it in the Log, right-click it → **Revert Commit** and confirm.'),
          buttons: [btn.log()],
          check: async ({ sb, vars }) => (await sb.rev('HEAD^')) === vars.head && (await sb.same(vars.good, 'HEAD', 'menu.txt')),
          solve: async ({ sb, vars }) => void (await sb.run(['revert', '--no-edit', `${vars.head}^`])),
        },
        {
          text: t('A new commit `Revert "Double all prices"` sits on top; the later commit by Maria is untouched. Push it so that everyone gets the fix.'),
          check: async ({ sb, vars }) => (await sb.same(vars.good, 'HEAD', 'menu.txt')) && (await sb.head()) !== vars.head && (await sb.serverHead()) === (await sb.head()),
          solve: async ({ sb }) => void (await sb.run(['push', '-q', 'origin', 'main'])),
        },
      ],
      outro: t('Revert is the safe way to undo anything that is already pushed. Tools that erase commits are only for commits nobody else has yet.'),
    },
    {
      id: 'cherry-pick',
      chapter: 'history',
      title: t('Take one commit from another branch (Cherry-pick)'),
      intro: t('You need one fix from another branch but not the rest of it. **Cherry-pick** copies a single commit onto the branch you are on.'),
      op: 'cherryPick',
      setup: async sb => {
        const base = await seed(sb);
        await sb.run(['checkout', '-q', '-b', 'experiment']);
        await sb.commit('Try a dark theme', { 'style.css': edit(STYLE, '#fffaf0', '#1e1e1e') });
        const fix = await sb.commit('Fix the page encoding', { 'index.html': CHARSET });
        await sb.commit('Try huge fonts', { 'style.css': edit(STYLE, '#fffaf0', '#1e1e1e') + '\np {\n  font-size: 40px;\n}\n' });
        await sb.run(['checkout', '-q', 'main']);
        return { base, fix };
      },
      steps: [
        {
          text: t('Open the Log. The branch `experiment` has commits that `main` lacks. How many?'),
          buttons: [btn.log()],
          quiz: { options: ['2', '3', '4'], answer: 1 },
        },
        {
          text: t('Only **Fix the page encoding** is worth taking. Right-click that commit → **Cherry-Pick onto main** and confirm.'),
          check: async ({ sb, vars }) => (await sb.branch()) === 'main' && (await sb.rev('HEAD^')) === vars.base && (await sb.same(vars.fix, 'HEAD', 'index.html')) && (await sb.same(vars.base, 'HEAD', 'style.css')),
          solve: async ({ sb, vars }) => void (await sb.run(['cherry-pick', vars.fix])),
        },
      ],
      outro: t('`main` got a copy of the fix as a new commit; the experiment stays where it was. The copy has its own ID: for Git these are two different commits.'),
    },
    {
      id: 'squash',
      chapter: 'history',
      title: t('Tidy up commits before pushing (Squash)'),
      intro: t('`wip`, `wip 2`, `fix typo`… Before sharing, combine such commits into one clear commit with **Squash**. Do this only with commits that are **not pushed** yet.'),
      op: 'squash',
      setup: async sb => {
        const base = await seed(sb);
        await sb.addServer();
        await sb.commit('wip: tea menu', { 'menu.txt': MENU + 'Green tee     2.00\n' });
        await sb.commit('wip 2', { 'menu.txt': MENU + 'Green tee     2.00\nIced tea      2.50\n' });
        const tip = await sb.commit('fix typo', { 'menu.txt': TEA + 'Iced tea      2.50\n' });
        return { base, tip };
      },
      steps: [
        {
          text: t('In the Log, select the three top commits (click the first, Shift+click the last), right-click → **Squash 3 Commits…**. Write one good message, for example `Add the tea menu`, and confirm.'),
          hint: t('The files do not change at all: only the way history tells the story does.'),
          buttons: [btn.log()],
          check: async ({ sb, vars }) => (await sb.rev('HEAD^')) === vars.base && (await sb.same(vars.tip, 'HEAD')),
          solve: async ({ sb, vars }) => {
            await sb.run(['reset', '-q', '--soft', vars.base]);
            await sb.run(['commit', '-q', '-m', 'Add the tea menu']);
          },
        },
        {
          text: t('One tidy commit instead of three. Now **Push** it.'),
          check: async ({ sb, vars }) => (await sb.rev('HEAD^')) === vars.base && (await sb.same(vars.tip, 'HEAD')) && (await sb.serverHead()) === (await sb.head()),
          solve: async ({ sb }) => void (await sb.run(['push', '-q', 'origin', 'main'])),
        },
      ],
      outro: t('The same right-click menu has **Edit Commit Message…** and **Drop Commit…**. All of them rewrite history, so use them before pushing, not after.'),
    },
    {
      id: 'recover',
      chapter: 'history',
      title: t('Bring back lost commits (Recover)'),
      intro: t('Git remembers every position your branch has ever had. Even after a wrong reset or a dropped commit, **Recover Earlier State** takes you back.'),
      op: 'recover',
      setup: async sb => {
        await seed(sb);
        await sb.commit('Add a tea section', { 'menu.txt': TEA });
        const lost = await sb.commit('Add desserts', { 'menu.txt': TEA + 'Cheesecake    3.20\n' });
        await sb.run(['reset', '-q', '--hard', 'HEAD~2']);
        return { lost };
      },
      steps: [
        {
          text: t('A wrong reset has just thrown away your last two commits: `Add a tea section` and `Add desserts` are not in the Log any more. Press **Recover** (the clock icon in the Commit view toolbar), pick the line **Commit: Add desserts** — the moment right after that commit — and confirm.'),
          hint: t('The list is the journal of your branch, newest first. Every line is a state you can return to.'),
          buttons: [btn.commit()],
          check: async ({ sb, vars }) => (await sb.head()) === vars.lost,
          solve: async ({ sb, vars }) => void (await sb.run(['reset', '-q', '--hard', vars.lost])),
        },
        {
          text: t('Open the Log: both commits are back, as if nothing had happened.'),
          buttons: [btn.log()],
          signal: 'log',
        },
      ],
      outro: t('Committed work is very hard to lose: for about a month Git keeps even the commits that no branch points to. Only changes that were never committed cannot be recovered.'),
    },
  ];
}

const SERVER_JS = `const menu = require('./menu.json');

function listMenu() {
  return menu;
}

module.exports = { listMenu };
`;

export function multi(): Lesson[] {
  return [
    {
      id: 'multi',
      chapter: 'multi',
      title: t('Several repositories in one project'),
      intro: t('Big projects often consist of several repositories: the main one plus others in sub-folders. MegaGit shows them together and can commit, branch, update and push in all of them at once.'),
      setup: async sb => {
        await sb.init();
        const root = await sb.commit('Add the site', { 'index.html': INDEX, 'style.css': STYLE, 'menu.txt': MENU, '.gitignore': '/repos/\n' }, MARIA);
        const api = sb.abs('repos/api');
        await sb.init(api);
        const apiBase = await sb.commit('Add the menu API', { 'server.js': SERVER_JS, 'menu.json': '["Espresso", "Americano", "Cappuccino", "Latte"]\n' }, TOM, api);
        const web = sb.abs('repos/web');
        await sb.init(web);
        await sb.commit('Add the order form', { 'order.html': '<form>\n  <input name="drink">\n  <button>Order</button>\n</form>\n' }, MARIA, web);
        await sb.write('menu.txt', MENU + 'Delivery      1.50\n');
        await sb.write('server.js', SERVER_JS.replace('module.exports = { listMenu };', 'function deliveryPrice() {\n  return 1.5;\n}\n\nmodule.exports = { listMenu, deliveryPrice };'), api);
        return { root, apiBase };
      },
      steps: [
        {
          text: t('Look at the Commit view: every repository has a line of its own with its branch. How many repositories does this project have?'),
          buttons: [btn.commit()],
          quiz: { options: ['1', '2', '3'], answer: 2 },
        },
        {
          text: t('The task "delivery" touched two repositories: `coffee-shop` and `api` both have a changed file. Tick both files, write one message and press **Commit** — MegaGit commits in each repository.'),
          check: async ({ sb, vars }) => (await sb.count(`${vars.root}..HEAD`)) > 0 && (await sb.count(`${vars.apiBase}..HEAD`, sb.abs('repos/api'))) > 0,
          solve: async ({ sb }) => {
            await sb.commit('Add delivery');
            await sb.commit('Add delivery', {}, undefined, sb.abs('repos/api'));
          },
        },
        {
          text: t('Start the next task everywhere at once: Branches → **New Branch…**, name it `feature/loyalty` and keep all three repositories ticked.'),
          hint: t('In the Branches list, branches that exist in several repositories can also be checked out everywhere with one click.'),
          buttons: [btn.branches()],
          check: async ({ sb }) => {
            const names = await Promise.all([sb.branch(), sb.branch(sb.abs('repos/api')), sb.branch(sb.abs('repos/web'))]);
            return !['', 'main'].includes(names[0]) && names.every(n => n === names[0]);
          },
          solve: async ({ sb }) => {
            for (const dir of [sb.project, sb.abs('repos/api'), sb.abs('repos/web')]) await sb.run(['checkout', '-q', '-b', 'feature/loyalty'], dir);
          },
        },
      ],
      outro: t('Update, Push and Fetch work across all repositories too, and the Log draws their commits in one list. Nested repositories are found automatically (see the "Scan Depth" setting).'),
    },
  ];
}
