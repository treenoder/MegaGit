// Chapter "First steps": repository, commit, choosing what to commit, reading history, .gitignore.
import { t } from '../../i18n';
import { Lesson } from '../lesson';
import { MARIA, TOM } from '../sandbox';
import { INDEX, MENU, README, STYLE, btn, commitsOf, edit, seed } from './project';

export function basics(): Lesson[] {
  return [
    {
      id: 'repo',
      chapter: 'start',
      title: t('Create a repository, make the first commit'),
      intro: t('A **repository** is a folder whose history Git remembers. A **commit** is a save point: a snapshot of your files with a note. The practice project is just a folder so far — Git knows nothing about it.'),
      op: 'commit',
      setup: async sb => {
        await sb.write('index.html', INDEX);
        await sb.write('style.css', STYLE);
        await sb.write('menu.txt', MENU);
      },
      steps: [
        {
          text: t('Open the Commit view and press **Create Repository**. A preview explains what is about to happen — confirm it.'),
          hint: t('MegaGit shows such a preview before every operation: what changes, which git command runs and how to undo it.'),
          buttons: [btn.commit()],
          check: ({ sb }) => sb.exists('.git/HEAD'),
          solve: ({ sb }) => sb.init(),
        },
        {
          text: t('The three files are listed under **Unversioned Files**. Tick them all, type a message (for example `Initial commit`) and press **Commit**.'),
          hint: t('Only ticked files get into a commit. If Git asks for your name and email, enter them: every commit is signed with them.'),
          check: async ({ sb }) => !!(await sb.head()),
          solve: async ({ sb }) => void (await sb.commit('Initial commit')),
        },
        {
          text: t('Open the Log (bottom panel): your first commit is there. Click it to see the files it contains.'),
          buttons: [btn.log()],
          signal: 'log',
        },
      ],
      outro: t('The folder is a repository now and has its first save point. Whatever happens to the files later, this state can always be brought back.'),
    },
    {
      id: 'commit',
      chapter: 'start',
      title: t('Save a change: diff, tick, commit'),
      intro: t('The everyday loop is **edit → look at the diff → tick → commit**. Small commits with clear messages are easy to understand and easy to undo.'),
      op: 'stage',
      setup: async sb => ({ base: await seed(sb) }),
      steps: [
        {
          text: t('Open `menu.txt`, change any price and save the file (Ctrl+S).'),
          buttons: [btn.file('menu.txt')],
          check: ({ sb }) => sb.changed('menu.txt'),
          solve: ({ sb }) => sb.write('menu.txt', edit(MENU, 'Espresso      2.50', 'Espresso      2.80')),
        },
        {
          text: t('The file appeared in the Commit view under **Changes**. Click it: the diff shows the old line in red and the new one in green.'),
          hint: t('Looking at the diff before every commit is the cheapest way to catch mistakes.'),
          buttons: [btn.commit()],
          signal: 'diff',
        },
        {
          text: t('Tick the file, write what you changed (for example `Raise the espresso price`) and press **Commit** (Ctrl+Enter in the message box).'),
          check: async ({ sb, vars }) => (await sb.count(`${vars.base}..HEAD`)) > 0 && !(await sb.changed('menu.txt')) && !(await sb.same(vars.base, 'HEAD', 'menu.txt')),
          solve: async ({ sb }) => void (await sb.commit('Raise the espresso price')),
        },
      ],
      outro: t('Committed changes leave the Commit view: they are safe in history now. The commit exists only on your computer until you push it.'),
    },
    {
      id: 'selective',
      chapter: 'start',
      title: t('Commit only a part of your changes'),
      intro: t('Two unrelated things changed at once? Make two commits. The ticks decide what the next commit contains; unticked changes simply stay in your files.'),
      setup: async sb => {
        const base = await seed(sb);
        await sb.write('README.md', README + '\nOpen daily from 8:00 to 20:00.\n');
        await sb.write('style.css', edit(STYLE, '#fffaf0', '#f3e9dc'));
        return { base };
      },
      steps: [
        {
          text: t('Two files are changed: `README.md` (a new line of text) and `style.css` (a new background colour). Tick **only** `README.md` and commit it with a message of its own.'),
          hint: t('Committed both together? **Restart lesson** below brings the exercise back.'),
          buttons: [btn.commit()],
          check: async ({ sb, vars }) => (await commitsOf(sb, vars.base, ['README.md'])) > 0,
          solve: async ({ sb }) => {
            await sb.run(['add', '--', 'README.md']);
            await sb.run(['commit', '-q', '-m', 'Add opening hours to README']);
          },
        },
        {
          text: t('Now tick `style.css` and commit it separately.'),
          check: async ({ sb, vars }) => (await commitsOf(sb, vars.base, ['README.md'])) > 0 && (await commitsOf(sb, vars.base, ['style.css'])) > 0,
          solve: async ({ sb }) => {
            await sb.run(['add', '--', 'style.css']);
            await sb.run(['commit', '-q', '-m', 'Warm up the background colour']);
          },
        },
      ],
      outro: t('Each commit tells one story now. Later you can review or undo the colour change without touching the text.'),
    },
    {
      id: 'history',
      chapter: 'start',
      title: t('Read the history'),
      intro: t('The Log shows every commit: who made it, when and what changed. It answers questions like "when did this break?" and "why is this line here?".'),
      setup: async sb => {
        await seed(sb);
        const seasonal = MENU + 'Pumpkin Latte 4.50\n';
        await sb.commit('Add seasonal drinks', { 'menu.txt': seasonal }, TOM);
        await sb.commit('Make the page title friendlier', { 'index.html': edit(INDEX, '<h1>Bean There Coffee</h1>', '<h1>Welcome to Bean There Coffee</h1>') }, MARIA);
        await sb.commit('Raise the cappuccino price', { 'menu.txt': edit(seasonal, 'Cappuccino    3.50', 'Cappuccino    3.80') }, MARIA);
      },
      steps: [
        {
          text: t('Open the Log and click the commit **Raise the cappuccino price**. Its files appear on the right; click `menu.txt` there to see the diff. What was the price **before** that commit?'),
          buttons: [btn.log()],
          quiz: { options: ['3.20', '3.50', '3.80'], answer: 1 },
        },
        {
          text: t('Open `menu.txt`, right-click inside the editor and choose **MegaGit → Show History of This File**. The Log now lists only the commits that touched this file. How many are there?'),
          buttons: [btn.file('menu.txt')],
          quiz: { options: ['2', '3', '5'], answer: 1 },
        },
        {
          text: t('In the same menu choose **Annotate with Git Blame**: every line gets its author and date. Who was the last to change the `Cappuccino` line?'),
          hint: t('Hover an annotation to see the whole commit. Run the command again to hide the annotations.'),
          quiz: { options: ['Maria Petrova', 'Tom Baker', t('Me')], answer: 0 },
        },
      ],
      outro: t('Log, file history and annotations are read-only: you cannot break anything by looking. Use them whenever a piece of code surprises you.'),
    },
    {
      id: 'ignore',
      chapter: 'start',
      title: t('Keep files out of Git (.gitignore)'),
      intro: t('Logs, build output, passwords: some files must never get into history. A line in the `.gitignore` file makes Git stop noticing them.'),
      op: 'ignore',
      setup: async sb => {
        await seed(sb);
        await sb.write('debug.log', '12:00:01 server started\n12:00:07 GET /menu 200\n');
        await sb.write('passwords.txt', 'admin: correct-horse-battery\n');
      },
      steps: [
        {
          text: t('In the Commit view, under **Unversioned Files**, right-click `debug.log` → **Add to .gitignore…** and pick `*.log` — all log files at once.'),
          buttons: [btn.commit()],
          check: async ({ sb }) => (await sb.code(['check-ignore', '-q', 'debug.log'])) === 0,
          solve: async ({ sb }) => sb.write('.gitignore', (await sb.read('.gitignore')) + '*.log\n'),
        },
        {
          text: t('Do the same for `passwords.txt`; this time pick **Only this file**.'),
          check: async ({ sb }) => (await sb.code(['check-ignore', '-q', 'debug.log'])) === 0 && (await sb.code(['check-ignore', '-q', 'passwords.txt'])) === 0,
          solve: async ({ sb }) => sb.write('.gitignore', (await sb.read('.gitignore')) + '/passwords.txt\n'),
        },
        {
          text: t('Both files left the list, and a new file `.gitignore` appeared. Commit it: the rules will then work for your teammates too.'),
          check: async ({ sb }) => !!(await sb.ask(['ls-tree', '--name-only', 'HEAD', '.gitignore'])) && !(await sb.changed('.gitignore')) && (await sb.code(['check-ignore', '-q', 'passwords.txt'])) === 0,
          solve: async ({ sb }) => void (await sb.commit('Ignore logs and passwords')),
        },
      ],
      outro: t('Ignored files stay on your disk; Git just no longer offers to commit them. A file that is already committed has to be removed from Git first — ignoring alone does not hide it.'),
    },
  ];
}
