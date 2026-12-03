// The practice project of the tutorial (a tiny coffee-shop site) and helpers shared by the lessons.
import { t } from '../../i18n';
import { MARIA, Sandbox, StatusLine, TOM } from '../sandbox';
import { StepButton } from '../types';

export const INDEX = `<!doctype html>
<html>
  <head>
    <title>Bean There Coffee</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <h1>Bean There Coffee</h1>
    <p>Fresh coffee, friendly prices.</p>
  </body>
</html>
`;

export const STYLE = `body {
  font-family: sans-serif;
  background: #fffaf0;
  color: #3b2a1a;
}

h1 {
  color: #6f4e37;
}
`;

export const MENU = `Espresso      2.50
Americano     3.00
Cappuccino    3.50
Latte         4.00
`;

export const README = `# Bean There Coffee

The web site of a small coffee shop.

- index.html: the home page
- style.css: colours and fonts
- menu.txt: drinks and prices
`;

/** `text` with `from` replaced by `to`; throws when `from` is missing, so a typo in a lesson cannot go unnoticed. */
export function edit(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`"${from}" not found`);
  return text.replace(from, to);
}

/** The usual starting point: a repository with three commits by three people. Returns the last commit. */
export async function seed(sb: Sandbox): Promise<string> {
  await sb.init();
  await sb.commit('Add the home page', { 'index.html': INDEX, 'style.css': STYLE }, MARIA);
  await sb.commit('Add the menu', { 'menu.txt': MENU }, TOM);
  return sb.commit('Describe the project in README', { 'README.md': README });
}

export const btn = {
  commit: (): StepButton => ({ label: t('Open Commit View'), command: 'megagit.showCommit' }),
  log: (): StepButton => ({ label: t('Open Log'), command: 'megagit.showLog' }),
  branches: (): StepButton => ({ label: t('Open Branches'), command: 'megagit.branches' }),
  file: (name: string): StepButton => ({ label: t('Open {0}', name), open: name }),
};

/** Shared hint for exercises that cannot be continued after a wrong move. */
export const restartHint = (): string => t('Went a different way? **Restart lesson** below brings the exercise back.');

/** Commits after `base` that changed exactly these files. */
export async function commitsOf(sb: Sandbox, base: string, files: string[]): Promise<number> {
  const want = [...files].sort().join('\n');
  let n = 0;
  for (const rev of (await sb.ask(['rev-list', `${base}..HEAD`])).split('\n').filter(Boolean)) {
    if ((await sb.filesOf(rev)).join('\n') === want) n++;
  }
  return n;
}

export const isConflict = (s: StatusLine): boolean => s.x === 'U' || s.y === 'U' || (s.x === 'A' && s.y === 'A') || (s.x === 'D' && s.y === 'D');
