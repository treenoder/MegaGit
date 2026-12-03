// Chapter "Branches": new branch, merge, conflict, stash.
import { t } from '../../i18n';
import { Lesson } from '../lesson';
import { Sandbox, TOM } from '../sandbox';
import { INDEX, MENU, btn, edit, isConflict, seed } from './project';

const TEA = MENU + 'Green tea     2.00\n';
const ICED = TEA + 'Iced tea      2.50\n';

/** Number of moves HEAD has made (commits, checkouts, resets…). */
async function moves(sb: Sandbox): Promise<number> {
  return (await sb.ask(['reflog', '--format=%h'])).split('\n').filter(Boolean).length;
}

export function branches(): Lesson[] {
  return [
    {
      id: 'branch',
      chapter: 'branches',
      title: t('Start a task in a new branch'),
      intro: t('A **branch** is a separate line of commits. Do every task in a branch of its own: `main` stays in working order, and a half-done task bothers nobody.'),
      op: 'newBranch',
      setup: async sb => void (await seed(sb)),
      steps: [
        {
          text: t('Open **Branches** (click the branch name in the status bar) → **New Branch…**. Name it `feature/tea` and create it.'),
          buttons: [btn.branches()],
          check: async ({ sb }) => !['', 'main'].includes(await sb.branch()),
          solve: async ({ sb }) => void (await sb.run(['checkout', '-q', '-b', 'feature/tea'])),
        },
        {
          text: t('You are on the new branch now. Add a line like `Green tea  2.00` to `menu.txt`, save, and commit it.'),
          buttons: [btn.file('menu.txt')],
          check: async ({ sb }) => (await sb.branch()) !== 'main' && (await sb.count('main..HEAD')) > 0,
          solve: async ({ sb }) => void (await sb.commit('Add green tea', { 'menu.txt': TEA })),
        },
        {
          text: t('Switch back: Branches → `main` → **Checkout**. Then look at `menu.txt`: the tea is gone — it lives in the other branch.'),
          buttons: [btn.branches(), btn.file('menu.txt')],
          check: async ({ sb }) => (await sb.branch()) === 'main' && !!(await sb.ask(['for-each-ref', '--format=%(refname:short)', '--no-merged', 'main', 'refs/heads'])),
          solve: async ({ sb }) => void (await sb.run(['checkout', '-q', 'main'])),
        },
      ],
      outro: t('Nothing is lost: check the branch out again and the tea is back. The next lesson shows how to bring a finished branch into `main`.'),
    },
    {
      id: 'merge',
      chapter: 'branches',
      title: t('Merge a finished branch'),
      intro: t('The task is done — its commits should become part of `main`. **Merge** joins another branch into the one you are on.'),
      op: 'merge',
      setup: async sb => {
        await seed(sb);
        await sb.run(['checkout', '-q', '-b', 'feature/tea']);
        await sb.commit('Add a tea section', { 'menu.txt': TEA });
        const tip = await sb.commit('Add iced tea', { 'menu.txt': ICED });
        await sb.run(['checkout', '-q', 'main']);
        await sb.commit('Make the page title friendlier', { 'index.html': edit(INDEX, '<h1>Bean There Coffee</h1>', '<h1>Welcome to Bean There Coffee</h1>') }, TOM);
        return { tip };
      },
      steps: [
        {
          text: t('You are on `main`; the branch `feature/tea` holds two finished commits. Open Branches → `feature/tea` → **Merge feature/tea into main**. Read the preview and confirm.'),
          hint: t('The preview lists exactly which commits will arrive and draws the history before and after.'),
          buttons: [btn.branches()],
          check: async ({ sb, vars }) => (await sb.branch()) === 'main' && (await sb.within(vars.tip, 'HEAD')),
          solve: async ({ sb }) => void (await sb.run(['merge', '-q', '--no-edit', 'feature/tea'])),
        },
        {
          text: t('Look at the Log: two lines of history meet in a merge commit. The branch has done its job — remove it: Branches → `feature/tea` → **Delete…**.'),
          buttons: [btn.log(), btn.branches()],
          check: async ({ sb, vars }) => (await sb.within(vars.tip, 'HEAD')) && !(await sb.rev('refs/heads/feature/tea')),
          solve: async ({ sb }) => void (await sb.run(['branch', '-q', '-d', 'feature/tea'])),
        },
      ],
      outro: t('Deleting a merged branch deletes only its name: the commits are part of `main` now.'),
    },
    {
      id: 'conflict',
      chapter: 'branches',
      title: t('Resolve a merge conflict'),
      intro: t('A **conflict** appears when both branches changed the same lines. Git stops and asks you to decide. Nothing is lost, and **Abort** always takes you back.'),
      op: 'resolve',
      setup: async sb => {
        await seed(sb);
        await sb.run(['checkout', '-q', '-b', 'feature/prices']);
        const tip = await sb.commit('Lower the espresso price', { 'menu.txt': edit(MENU, 'Espresso      2.50', 'Espresso      2.20') });
        await sb.run(['checkout', '-q', 'main']);
        await sb.commit('Raise the espresso price', { 'menu.txt': edit(MENU, 'Espresso      2.50', 'Espresso      2.80') }, TOM);
        return { tip };
      },
      steps: [
        {
          text: t('Merge `feature/prices` into `main`: Branches → `feature/prices` → **Merge feature/prices into main**. Git will stop: both branches changed the espresso price.'),
          buttons: [btn.branches()],
          check: async ({ sb, vars }) => (await sb.merging()) || (await sb.within(vars.tip, 'HEAD')),
          solve: async ({ sb }) => void (await sb.run(['merge', '--no-edit', 'feature/prices']).catch(() => undefined)),
        },
        {
          text: t('The Commit view shows a banner and puts `menu.txt` under **Conflicts**. Right-click the file and choose **Accept Version from "main"** or **from "feature/prices"** — you decide whose price wins.'),
          hint: t('For a line-by-line decision press **Resolve** instead; when the file looks right, right-click it → **Mark as Resolved**. Lost? **Abort** in the banner undoes the merge, then start again.'),
          buttons: [btn.commit()],
          check: async ({ sb, vars }) => ((await sb.merging()) && !(await sb.status()).some(isConflict)) || (await sb.within(vars.tip, 'HEAD')),
          solve: async ({ sb }) => {
            await sb.run(['checkout', '--theirs', '--', 'menu.txt']);
            await sb.run(['add', '--', 'menu.txt']);
          },
        },
        {
          text: t('No conflicts are left. Press **Continue** in the banner to finish the merge.'),
          check: async ({ sb, vars }) => !(await sb.merging()) && (await sb.within(vars.tip, 'HEAD')),
          solve: async ({ sb }) => void (await sb.run(['commit', '-q', '--no-edit'])),
        },
      ],
      outro: t('That is all a conflict is: Git asks, you answer, the merge goes on. The same banner and the same steps appear for rebase and cherry-pick.'),
    },
    {
      id: 'stash',
      chapter: 'branches',
      title: t('Switch tasks without committing (Stash)'),
      intro: t('An urgent bug arrives while your work is half-done. **Stash** puts the uncommitted changes on a shelf and leaves your files clean; later you take them back.'),
      op: 'stash',
      setup: async sb => {
        await seed(sb);
        await sb.run(['checkout', '-q', '-b', 'feature/tea']);
        await sb.commit('Add a tea section', { 'menu.txt': TEA });
        await sb.write('menu.txt', TEA + 'Iced tea      ?.??\n');
        return { moves: String(await moves(sb)) };
      },
      steps: [
        {
          text: t('You are in the middle of work on `feature/tea`: `menu.txt` has an unfinished change. Press **Stash** (the box icon in the Commit view toolbar) and confirm.'),
          buttons: [btn.commit()],
          check: async ({ sb }) => (await sb.stashes()) > 0 && !(await sb.status()).length,
          solve: async ({ sb }) => void (await sb.run(['stash', 'push', '-q', '--include-untracked'])),
        },
        {
          text: t('Your files are clean. Switch to `main` (Branches → `main` → **Checkout**) — that is where the urgent fix would be made.'),
          buttons: [btn.branches()],
          check: async ({ sb }) => (await sb.branch()) === 'main' && (await sb.stashes()) > 0,
          solve: async ({ sb }) => void (await sb.run(['checkout', '-q', 'main'])),
        },
        {
          text: t('The bug is fixed, back to the task: checkout `feature/tea`, then open **Shelf (stashes)** in the Commit view and press ↑ on the stash to take the changes back.'),
          buttons: [btn.branches(), btn.commit()],
          check: async ({ sb, vars }) => (await sb.branch()) === 'feature/tea' && !(await sb.stashes()) && (await sb.changed('menu.txt')) && (await moves(sb)) >= +vars.moves + 2,
          solve: async ({ sb }) => {
            await sb.run(['checkout', '-q', 'feature/tea']);
            await sb.run(['stash', 'pop', '-q']);
          },
        },
      ],
      outro: t('A stash is not tied to a branch: you can take the changes back anywhere. MegaGit also offers to carry changes along by itself when you switch branches (Smart Checkout).'),
    },
  ];
}
