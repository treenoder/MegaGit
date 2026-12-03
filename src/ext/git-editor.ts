// Helper executed by git as GIT_SEQUENCE_EDITOR / GIT_EDITOR during scripted rebases.
// It rewrites the rebase todo list (or the commit message) according to a plan file prepared by MegaGit.
// Usage: node git-editor.js <file-to-edit>   with env MEGAGIT_PLAN=<path to plan json>
import { readFileSync, writeFileSync } from 'fs';
import { basename } from 'path';

interface Plan {
  /** full hash -> new todo command */
  actions?: Record<string, 'drop' | 'reword' | 'fixup' | 'squash' | 'edit'>;
  /** Move these commits (full hashes, oldest first) right after `after`. */
  move?: { after: string; hashes: string[] };
  message?: string;
  /** The whole todo list, written as is (interactive rebase prepared in MegaGit). */
  todo?: string;
}

function main(): void {
  const file = process.argv[process.argv.length - 1];
  const planPath = process.env.MEGAGIT_PLAN;
  if (!file || !planPath) return;
  const plan = JSON.parse(readFileSync(planPath, 'utf8')) as Plan;
  if (basename(file) !== 'git-rebase-todo') {
    if (plan.message !== undefined) writeFileSync(file, plan.message.replace(/\s*$/, '\n'));
    return;
  }
  if (plan.todo !== undefined) {
    writeFileSync(file, plan.todo);
    return;
  }
  let lines = readFileSync(file, 'utf8').split('\n');
  const re = /^(pick|p)\s+([0-9a-f]{4,40})\b(.*)$/;
  const find = (abbrev: string, list: string[]) => list.find(h => h.startsWith(abbrev));
  const actions = plan.actions ?? {};
  const moved: string[] = [];
  if (plan.move) {
    const order = plan.move.hashes;
    const picked = new Map<string, string>();
    lines = lines.filter(line => {
      const m = re.exec(line);
      const full = m && find(m[2], order);
      if (m && full) {
        picked.set(full, line);
        return false;
      }
      return true;
    });
    for (const h of order) {
      const l = picked.get(h);
      if (l) moved.push(l);
    }
  }
  const out: string[] = [];
  const rewrite = (line: string): string => {
    const m = re.exec(line);
    if (!m) return line;
    const full = find(m[2], Object.keys(actions));
    return full ? `${actions[full]} ${m[2]}${m[3]}` : line;
  };
  for (const line of lines) {
    out.push(rewrite(line));
    const m = re.exec(line);
    if (plan.move && m && plan.move.after.startsWith(m[2])) for (const l of moved) out.push(rewrite(l));
  }
  writeFileSync(file, out.join('\n'));
}

try {
  main();
} catch (e) {
  console.error(String(e));
  process.exit(1);
}
