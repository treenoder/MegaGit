// Catalog of operations: plain-language explanation, risk level and a before/after picture for each.
// One source feeds tooltips, preview dialogs and the guide.
import { Danger, Diagram } from '../host';
import { t } from '../i18n';

export interface OpInfo {
  id: string;
  title: string;
  /** What the operation does. */
  what: string;
  /** When you would use it. */
  when: string;
  /** How to undo it. */
  undo: string;
  danger: Danger;
  diagram?: Diagram;
}

export interface Names {
  cur?: string;
  other?: string;
  new?: string;
  tag?: string;
}

const short = (s: string) => (s.length > 22 ? s.slice(0, 21) + '…' : s).replace(/[\s|]/g, '_');

/** Replaces {cur}/{other}/{new}/{tag} placeholders in a diagram with real names. */
export function fillDiagram(d: Diagram | undefined, names: Names, defaults: Required<Names>): Diagram | undefined {
  if (!d || d.type !== 'graph') return d;
  const n = { ...defaults, ...Object.fromEntries(Object.entries(names).filter(([, v]) => v)) } as Required<Names>;
  const fill = (s: string) => s.replace(/\{(cur|other|new|tag)\}/g, (_, k: keyof Names) => short(n[k]));
  return { ...d, before: fill(d.before), after: fill(d.after) };
}

const g = (before: string, after: string, note?: string): Diagram => ({ type: 'graph', before, after, note });

type Def = Omit<OpInfo, 'id'> & { names?: Names };

function defs(): Record<string, Def> {
  return {
    stage: {
      title: t('Include in commit'),
      what: t('Marks the file to go into your next commit. Nothing is saved to history yet — you are only choosing what will be saved.'),
      when: t('You changed several files but want to commit only some of them, or you want to review exactly what goes into the commit.'),
      undo: t('Untick the file. Your edits stay untouched.'),
      danger: 0,
      diagram: {
        type: 'zones',
        before: { work: ['report.txt', 'notes.txt'], stage: [] },
        after: { work: ['notes.txt'], stage: ['report.txt+'] },
        note: t('The file content does not change. Only the "will be committed" mark moves.'),
      },
    },
    commit: {
      title: t('Commit'),
      what: t('Saves a snapshot of the ticked files into the history of the current branch, with your message. The commit stays on your computer until you push.'),
      when: t('You finished a logical piece of work and want a save point you can always return to.'),
      undo: t('Use "Undo Commit": the commit disappears and its changes come back as uncommitted changes.'),
      danger: 0,
      diagram: {
        type: 'zones',
        before: { work: ['notes.txt'], stage: ['report.txt'], local: ['A', 'B'], remote: ['A', 'B'] },
        after: { work: ['notes.txt'], stage: [], local: ['A', 'B', 'C+'], remote: ['A', 'B'] },
        note: t('Only ticked files go into the commit. The server is not touched until you push.'),
      },
    },
    amend: {
      title: t('Amend last commit'),
      what: t('Replaces the last commit with a corrected one: the ticked changes are added to it and you can fix its message.'),
      when: t('You forgot a file or made a typo in the last commit and have not pushed it yet.'),
      undo: t('Use "Recover Earlier State" and pick the entry before the amend.'),
      danger: 1,
      diagram: g('A B<A C<B | {cur}@C!', "A B<A C<B@1- C'<B+ | {cur}@C'!", t('The old commit C is replaced by the new C′. If C was already pushed, you will need a force push.')),
    },
    rollback: {
      title: t('Rollback changes'),
      what: t('Throws away your uncommitted edits in the selected files and returns them to the state of the last commit.'),
      when: t('You experimented, it did not work out, and you want the files back as they were.'),
      undo: t('Cannot be undone by Git: the edits were never committed. (Your editor\'s Local History / Timeline may still have them.)'),
      danger: 2,
      diagram: {
        type: 'zones',
        before: { work: ['report.txt'], local: ['A', 'B'] },
        after: { work: ['report.txt-'], local: ['A', 'B'] },
        note: t('The edits are deleted for good. Committed history is not affected.'),
      },
    },
    push: {
      title: t('Push'),
      what: t('Uploads your new commits from this computer to the server, so teammates can get them and your work is backed up.'),
      when: t('You have commits that exist only on your computer (the ↑ counter) and you are ready to share them.'),
      undo: t('Pushed commits are visible to others. To cancel their effect safely, use "Revert Commit" and push again.'),
      danger: 0,
      diagram: {
        type: 'zones',
        before: { local: ['A', 'B', 'C'], remote: ['A'] },
        after: { local: ['A', 'B', 'C'], remote: ['A', 'B+', 'C+'] },
        note: t('Your files and local history do not change.'),
      },
    },
    forcePush: {
      title: t('Force push'),
      what: t('Makes the server branch identical to yours, even if it means removing commits that exist on the server but not in your branch.'),
      when: t('You rewrote commits that were already pushed (amend, rebase, squash) on a branch only you work on.'),
      undo: t('Hard: removed server commits can be restored only by someone who still has them locally.'),
      danger: 2,
      diagram: g('A B<A C<B X<A@1 | {cur}@C! origin/{cur}@X', 'A B<A C<B X<A@1- | {cur}@C! origin/{cur}@C', t('Commit X disappears from the server. MegaGit uses the safe variant (--force-with-lease) which refuses if someone pushed after your last fetch.')),
    },
    fetch: {
      title: t('Fetch'),
      what: t('Downloads information about new commits and branches from the server. Your files and your branches are not changed.'),
      when: t('You want to see what teammates have pushed before deciding to update.'),
      undo: t('Nothing to undo: fetch never changes your work.'),
      danger: 0,
      diagram: g('A B<A | {cur}@B! origin/{cur}@B', 'A B<A C<B+ D<C+ | {cur}@B! origin/{cur}@D', t('Only the "origin/…" labels move. Your branch stays where it was.')),
    },
    updateMerge: {
      title: t('Update (merge)'),
      what: t('Downloads new commits from the server and joins them with yours using a merge commit.'),
      when: t('Teammates pushed to the same branch and you want their work. Safe default: your commits are not rewritten.'),
      undo: t('Click "Undo" in the notification, or use "Recover Earlier State".'),
      danger: 0,
      diagram: g('A B<A C<B X<B@1 Y<X@1 | {cur}@C! origin/{cur}@Y', 'A B<A C<B X<B@1 Y<X@1 M<C,Y+ | {cur}@M! origin/{cur}@Y', t('M is a merge commit that joins both lines of work.')),
    },
    updateRebase: {
      title: t('Update (rebase)'),
      what: t('Downloads new commits from the server and re-applies your unpushed commits on top of them. History stays a straight line.'),
      when: t('Your team prefers linear history without "Merge branch…" commits.'),
      undo: t('Click "Undo" in the notification, or use "Recover Earlier State".'),
      danger: 1,
      diagram: g('A B<A C<B X<B@1 Y<X@1 | {cur}@C! origin/{cur}@Y', "A B<A X<B Y<X C'<Y+ C<B@1- | {cur}@C'! origin/{cur}@Y", t('Your commit C is re-created as C′ on top of the server commits.')),
    },
    updateBranch: {
      title: t('Update a branch you are not on'),
      what: t('Downloads the new commits of this branch from the server and moves the branch forward to them. You stay on your current branch and your files are not touched.'),
      when: t('You are about to merge, rebase or compare with a branch (usually main) and want its latest state without switching to it.'),
      undo: t('Click "Undo" in the notification: the branch returns to where it was.'),
      danger: 0,
      names: { cur: 'feature', other: 'main' },
      diagram: g('A B<A E<B@1 | {cur}@E! {other}@B origin/{other}@B', 'A B<A C<B+ D<C+ E<B@1 | {cur}@E! {other}@D origin/{other}@D', t('Only the branch label moves. Your current branch and your files stay as they are.')),
    },
    checkout: {
      title: t('Checkout (switch branch)'),
      what: t('Switches your working folder to another branch: files change to look like that branch. New commits will go to it.'),
      when: t('You want to work on a different task, or look at someone else\'s branch.'),
      undo: t('Checkout the previous branch again.'),
      danger: 0,
      names: { cur: 'main', other: 'feature' },
      diagram: g('A B<A C<B D<B@1 | {cur}@C! {other}@D', 'A B<A C<B D<B@1 | {cur}@C {other}@D!', t('No commits change. Only the "you are here" marker moves, and the files in your folder follow it.')),
    },
    newBranch: {
      title: t('New branch'),
      what: t('Creates a new branch starting from the chosen commit. A branch is just a movable label: creating it copies nothing and is instant.'),
      when: t('You start a new task or experiment and want to keep it separate from the main line.'),
      undo: t('Delete the branch.'),
      danger: 0,
      names: { cur: 'main', new: 'feature' },
      diagram: g('A B<A | {cur}@B!', 'A B<A | {cur}@B {new}@B!', t('Both branches point to the same commit until you commit something new.')),
    },
    renameBranch: {
      title: t('Rename branch'),
      what: t('Changes the name of a local branch. Commits are not affected.'),
      when: t('The name has a typo or no longer describes the task.'),
      undo: t('Rename it back.'),
      danger: 0,
    },
    deleteBranch: {
      title: t('Delete branch'),
      what: t('Removes the branch label. Commits that are also part of another branch stay; commits that were only in this branch become unreachable.'),
      when: t('The task is finished and merged, or the experiment is abandoned.'),
      undo: t('The notification offers "Restore". Later: "Recover Earlier State" can find the commit for about a month.'),
      danger: 1,
      names: { cur: 'main', other: 'feature' },
      diagram: g('A B<A C<B@1 | {cur}@B! {other}@C', 'A B<A C<B@1- | {cur}@B!', t('If C was not merged anywhere, it is no longer shown in the log.')),
    },
    merge: {
      title: t('Merge into current'),
      what: t('Brings all commits of another branch into the current branch. If both branches have new commits, a merge commit joins them.'),
      when: t('A feature is finished and you want it in the main branch, or you want fresh changes from the main branch in your feature.'),
      undo: t('Click "Undo" in the notification (before pushing), or use "Recover Earlier State".'),
      danger: 0,
      names: { cur: 'main', other: 'feature' },
      diagram: g('A B<A C<B D<B@1 E<D@1 | {cur}@C! {other}@E', 'A B<A C<B D<B@1 E<D@1 M<C,E+ | {cur}@M! {other}@E', t('The other branch is not changed.')),
    },
    mergeFf: {
      title: t('Merge (fast-forward)'),
      what: t('The current branch has no commits of its own, so it simply moves forward to the other branch. No merge commit is needed.'),
      when: '',
      undo: t('Click "Undo" in the notification, or use "Recover Earlier State".'),
      danger: 0,
      names: { cur: 'main', other: 'feature' },
      diagram: g('A B<A C<B D<C | {cur}@B! {other}@D', 'A B<A C<B D<C | {cur}@D! {other}@D'),
    },
    rebase: {
      title: t('Rebase current onto…'),
      what: t('Moves the commits of your current branch so they start from the tip of another branch. The commits are re-created (they get new IDs).'),
      when: t('Your feature branch is behind the main branch and you want it up to date with a clean, linear history.'),
      undo: t('Click "Undo" in the notification, or use "Recover Earlier State".'),
      danger: 1,
      names: { cur: 'feature', other: 'main' },
      diagram: g("A B<A C<B D<B@1 E<D@1 | {other}@C {cur}@E!", "A B<A C<B D'<C+ E'<D'+ D<B@1- E<D@1- | {other}@C {cur}@E'!", t('D and E are replaced by copies D′ and E′. If they were already pushed, a force push is needed afterwards.')),
    },
    cherryPick: {
      title: t('Cherry-pick'),
      what: t('Copies the changes of the selected commit(s) onto the current branch as new commits. The original commits stay where they are.'),
      when: t('You need one specific fix from another branch without merging the whole branch.'),
      undo: t('Click "Undo" in the notification, or use "Undo Commit" / "Drop Commit" on the copy.'),
      danger: 0,
      names: { cur: 'main', other: 'feature' },
      diagram: g('A B<A C<B X<A@1 Y<X@1 | {cur}@C! {other}@Y', "A B<A C<B Y'<C+ X<A@1 Y<X@1 | {cur}@Y'! {other}@Y", t('Y′ has the same changes as Y, but it is a separate commit.')),
    },
    revert: {
      title: t('Revert commit'),
      what: t('Creates a new commit that undoes the changes of the selected commit. History is not rewritten, so this is safe for commits that are already pushed.'),
      when: t('A commit that is already shared turned out to be wrong.'),
      undo: t('Revert the revert, or use "Undo Commit" if not pushed yet.'),
      danger: 0,
      diagram: g('A B<A C<B | {cur}@C!', 'A B<A C<B R<C+ | {cur}@R!', t('R contains the opposite of B\'s changes. B itself stays in history.')),
    },
    reset: {
      title: t('Reset current branch to here'),
      what: t('Moves the current branch back (or forward) to the selected commit. Later commits leave the branch. What happens to their changes depends on the mode you choose.'),
      when: t('You want to throw away or redo the last few commits that are not pushed yet.'),
      undo: t('Use "Recover Earlier State" — Git remembers where the branch was for about a month. Uncommitted edits deleted by Hard mode cannot be recovered.'),
      danger: 2,
      diagram: g('A B<A C<B D<C | {cur}@D!', 'A B<A C<B- D<C- | {cur}@B!'),
    },
    undoCommit: {
      title: t('Undo commit'),
      what: t('Removes the last commit from the branch but keeps all its changes in your files, ticked and ready to be committed again.'),
      when: t('You committed too early, to the wrong branch, or want to split the commit differently.'),
      undo: t('Just commit again with the same message (it is remembered in the message history).'),
      danger: 1,
      diagram: g('A B<A C<B | {cur}@C!', 'A B<A C<B- | {cur}@B!', t('The changes from C are not lost: they return as uncommitted changes.')),
    },
    reword: {
      title: t('Edit commit message'),
      what: t('Changes the message of a commit. The commit and all commits after it are re-created with new IDs.'),
      when: t('There is a typo or a wrong task number in a commit message that is not pushed yet.'),
      undo: t('Use "Recover Earlier State".'),
      danger: 1,
      diagram: g('A B<A C<B | {cur}@C!', "A B'<A+ C'<B'+ B<A@1- C<B@1- | {cur}@C'!", t('Same changes, new message, new IDs.')),
    },
    squash: {
      title: t('Squash commits'),
      what: t('Combines the selected commits into one commit containing all their changes.'),
      when: t('You made several small "fix", "wip" commits and want one clean commit before sharing.'),
      undo: t('Use "Recover Earlier State".'),
      danger: 1,
      diagram: g('A B<A C<B D<C | {cur}@D!', 'A S<A+ B<A@1- C<B@1- D<C@1- | {cur}@S!', t('S contains the changes of B, C and D together.')),
    },
    drop: {
      title: t('Drop commit'),
      what: t('Removes the commit and its changes from the branch. Later commits are re-created without it.'),
      when: t('A commit that is not pushed yet is simply not needed.'),
      undo: t('Use "Recover Earlier State".'),
      danger: 2,
      diagram: g('A B<A C<B D<C | {cur}@D!', "A B<A D'<B+ C<B@1- D<C@1- | {cur}@D'!", t('The changes made in C disappear from your files.')),
    },
    stash: {
      title: t('Stash changes'),
      what: t('Puts your uncommitted changes away on a shelf and returns the files to the state of the last commit. Nothing is lost.'),
      when: t('You need a clean folder to switch branches or update, but your work is not ready to be committed.'),
      undo: t('Use "Unstash" to bring the changes back.'),
      danger: 0,
      diagram: {
        type: 'zones',
        before: { work: ['report.txt', 'notes.txt'], stash: [] },
        after: { work: [], stash: ['report.txt+', 'notes.txt+'] },
      },
    },
    unstash: {
      title: t('Unstash changes'),
      what: t('Brings stashed changes back into your files. "Pop" also removes them from the shelf; "Apply" keeps a copy there.'),
      when: t('You are back on your task and want to continue where you left off.'),
      undo: t('Stash again, or roll back the files.'),
      danger: 0,
      diagram: {
        type: 'zones',
        before: { work: [], stash: ['report.txt', 'notes.txt'] },
        after: { work: ['report.txt+', 'notes.txt+'], stash: [] },
      },
    },
    tag: {
      title: t('New tag'),
      what: t('Puts a permanent name on a commit, usually a version number. Unlike a branch, a tag never moves.'),
      when: t('You released a version and want to find that exact commit later.'),
      undo: t('Delete the tag.'),
      danger: 0,
      names: { tag: 'v1.0' },
      diagram: g('A B<A C<B | {cur}@C!', 'A B<A C<B | {cur}@C! #{tag}@B'),
    },
    checkoutRevision: {
      title: t('Checkout revision'),
      what: t('Shows the files exactly as they were at this commit. You are then "not on any branch" (detached HEAD): fine for looking around, but new commits made here are easy to lose.'),
      when: t('You want to run or inspect an old version of the project.'),
      undo: t('Checkout your branch again.'),
      danger: 1,
      diagram: g('A B<A C<B | {cur}@C!', 'A B<A C<B | {cur}@C HEAD@B!', t('To keep work started from here, create a branch first.')),
    },
    abort: {
      title: t('Abort operation'),
      what: t('Cancels the unfinished merge / rebase / cherry-pick and returns everything to the state before it started.'),
      when: t('The conflicts are too hard right now, or you started the operation by mistake.'),
      undo: t('Start the operation again.'),
      danger: 1,
    },
    continueOp: {
      title: t('Continue operation'),
      what: t('Tells Git that all conflicts are resolved and it can finish the merge / rebase / cherry-pick.'),
      when: t('Every conflicted file is resolved (no files left in the "Conflicts" group).'),
      undo: t('Click "Undo" in the notification, or use "Recover Earlier State".'),
      danger: 0,
    },
    recover: {
      title: t('Recover earlier state'),
      what: t('Git keeps a private journal of every position your branch has been at. This moves the current branch back to any of them — it brings back commits "lost" after a reset, rebase, amend or deleted branch.'),
      when: t('Something went wrong after a Git operation and you want things as they were before.'),
      undo: t('Recover again: the state you leave is also recorded in the journal.'),
      danger: 1,
      diagram: g('A B<A X<B | {cur}@X!', 'A B<A C<B+ D<C+ X<B@1- | {cur}@D!', t('The branch returns to the chosen earlier position.')),
    },
    ignore: {
      title: t('Add to .gitignore'),
      what: t('Adds a line to the .gitignore file, and Git stops showing the file: this one, every file or folder with the same name, or a whole folder. Typical for build output, logs and personal settings. A file that is already in the repository is taken out of it in the same step and stays on your disk.'),
      when: t('The file is generated or personal and should never be committed.'),
      undo: t('Remove the line from the .gitignore file.'),
      danger: 0,
    },
    history: {
      title: t('Show history'),
      what: t('Shows only the commits that changed this file or folder.'),
      when: t('You want to know when and why a file changed.'),
      undo: '',
      danger: 0,
    },
    annotate: {
      title: t('Annotate (blame)'),
      what: t('Shows next to every line who last changed it, when, and in which commit.'),
      when: t('You want to know why a line is the way it is, or whom to ask about it.'),
      undo: '',
      danger: 0,
    },
    resolve: {
      title: t('Resolve conflict'),
      what: t('A conflict means both sides changed the same lines and Git cannot choose for you. You pick one side, or combine them by hand.'),
      when: t('A merge, rebase, cherry-pick or unstash stopped and files appeared in the "Conflicts" group.'),
      undo: t('Until you continue, "Abort" returns everything to the state before the operation.'),
      danger: 1,
    },
  };
}

const DEFAULT_NAMES: Required<Names> = { cur: 'main', other: 'feature', new: 'feature', tag: 'v1.0' };

export function opInfo(id: string, names: Names = {}): OpInfo {
  const d = defs()[id];
  if (!d) return { id, title: id, what: '', when: '', undo: '', danger: 0 };
  const { names: own, ...rest } = d;
  return { id, ...rest, diagram: fillDiagram(d.diagram, names, { ...DEFAULT_NAMES, ...own }) };
}

/** Everything, with default names — for tooltips and the guide. */
export function allOps(): Record<string, OpInfo> {
  const out: Record<string, OpInfo> = {};
  for (const id of Object.keys(defs())) out[id] = opInfo(id);
  return out;
}
