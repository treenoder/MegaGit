// Content of the built-in guide: "I want to…" recipes. Texts are translated through t().
import { t } from './i18n';

export interface GuideStep {
  text: string;
  /** Button that performs the step: an action id (core/actions.ts) or a VS Code command id. */
  button?: { label: string; action?: string; command?: string };
}

export interface GuideTopic {
  id: string;
  group: string;
  title: string;
  lead: string;
  /** Operation cards (explanation + before/after picture) shown in the topic. */
  ops?: string[];
  steps?: GuideStep[];
  tips?: string[];
  /** Glossary-style definitions. */
  terms?: [string, string][];
}

export interface GuideGroup {
  id: string;
  title: string;
}

export function guideGroups(): GuideGroup[] {
  return [
    { id: 'start', title: t('Getting started') },
    { id: 'daily', title: t('Everyday work') },
    { id: 'branches', title: t('Branches') },
    { id: 'undo', title: t('Fixing mistakes') },
    { id: 'trouble', title: t('When something goes wrong') },
    { id: 'more', title: t('More') },
  ];
}

/** Which guide topic explains an operation (for "Learn more" links). */
export const OP_TOPIC: Record<string, string> = {
  stage: 'save', commit: 'save', amend: 'fix-message', rollback: 'discard', push: 'share', forcePush: 'rejected', fetch: 'get',
  update: 'get', updateMerge: 'get', updateRebase: 'get', updateBranch: 'get', checkout: 'switch', checkoutAll: 'multi', newBranch: 'new-task', renameBranch: 'new-task',
  deleteBranch: 'merge', deleteRemoteBranch: 'merge', merge: 'merge', mergeFf: 'merge', rebase: 'keep-fresh', cherryPick: 'cherry', revert: 'revert-pushed',
  reset: 'remove-commits', undoCommit: 'undo-commit', reword: 'fix-message', squash: 'remove-commits', drop: 'remove-commits', stash: 'pause',
  unstash: 'pause', tag: 'tags', checkoutRevision: 'detached', abort: 'conflicts', continueOp: 'conflicts', recover: 'recover', ignore: 'ignore',
  history: 'see', annotate: 'see', resolve: 'conflicts', init: 'first-commit', moveToNewBranch: 'protected', interactiveRebase: 'remove-commits', worktree: 'worktrees', worktreeRemove: 'worktrees',
};

export function guideTopics(): GuideTopic[] {
  const commitView = { label: t('Open Commit View'), command: 'megagit.showCommit' };
  const logView = { label: t('Open Log'), command: 'megagit.showLog' };
  const branches = { label: t('Open Branches'), command: 'megagit.branches' };
  return [
    {
      id: 'places',
      group: 'start',
      title: t('The four places where your work lives'),
      lead: t('Almost every Git question becomes easy once you know where your changes are right now. There are four places, and every Git operation simply moves changes between them.'),
      terms: [
        [t('1. Your files'), t('The folder you edit. Changes here are not saved in history yet — they can be lost.')],
        [t('2. Ticked for commit'), t('Files you ticked in the Commit view. Git calls this the "index" or "staging area". It is the list of what the next commit will contain.')],
        [t('3. Local history'), t('Commits on your computer. Safe: Git almost never loses a commit. Nobody else sees them yet.')],
        [t('4. Server'), t('The shared copy (GitHub, GitLab…), called a "remote". Teammates get your commits from here.')],
      ],
      ops: ['stage', 'commit', 'push'],
      tips: [t('Tick → Commit → Push: that is the whole everyday loop.'), t('Update goes the other way: Server → Local history → Your files.')],
    },
    {
      id: 'tour',
      group: 'start',
      title: t('A two-minute tour of MegaGit'),
      lead: t('MegaGit has three main places.'),
      steps: [
        { text: t('**Commit view** (side bar, Alt+0): your changed files, tick boxes, the commit message and the Commit button.'), button: commitView },
        { text: t('**Log** (bottom panel, Alt+9): the history as a graph. Click a commit to see its changes; right-click for actions.'), button: logView },
        { text: t('**Branches** (status bar at the bottom, or Alt+`): switch, create, merge and update branches.'), button: branches },
        { text: t('Hover any button or menu item for a second: a card explains what it does, with a before/after picture.') },
        { text: t('Before anything risky happens, MegaGit shows a preview with real numbers: which commits and files are affected, and how to undo it.') },
      ],
      tips: [t('Too many hints? Settings → MegaGit → Guidance: choose "risky" or "minimal".')],
    },
    {
      id: 'first-commit',
      group: 'start',
      title: t('Make my first commit'),
      lead: t('A commit is a save point: a snapshot of your files with a note. You can always look at it or return to it later.'),
      ops: ['commit'],
      steps: [
        { text: t('If the folder is not a repository yet, create one.'), button: { label: t('Create Repository'), command: 'megagit.init' } },
        { text: t('Open the Commit view. Your files are listed under "Unversioned Files".'), button: commitView },
        { text: t('Tick the files that belong to the project. Do not tick passwords, build output or personal settings — add those to .gitignore instead (right-click → Add to .gitignore).') },
        { text: t('Write a message: one short line saying what this is. For the first commit "Initial commit" is fine.') },
        { text: t('Press **Commit**. The files disappear from the list — they are saved. See the result in the Log.'), button: logView },
      ],
    },
    {
      id: 'save',
      group: 'daily',
      title: t('Save my work (commit)'),
      lead: t('Commit often: every time a small piece of work is done and the project still works. Small commits are easy to understand and easy to undo.'),
      ops: ['stage', 'commit'],
      steps: [
        { text: t('Open the Commit view and click a file to see exactly what you changed.'), button: commitView },
        { text: t('Tick the files that belong to this piece of work. Leave unrelated changes unticked for a later commit.') },
        { text: t('Write a message. Good: "Fix crash when cart is empty". Bad: "fix", "changes".') },
        { text: t('Press **Commit** (Ctrl+Enter in the message box). The commit is saved on your computer.') },
      ],
      tips: [t('Committed too early? "Undo Commit" brings everything back.'), t('The commit is not on the server until you Push.')],
    },
    {
      id: 'share',
      group: 'daily',
      title: t('Send my commits to the server (push)'),
      lead: t('Push uploads your new commits so teammates can get them — and so your work has a backup.'),
      ops: ['push'],
      steps: [
        { text: t('Look at the ↑ counter next to the branch name: that is how many commits exist only on your computer.') },
        { text: t('Press **Push**. The preview lists exactly which commits will be uploaded and where.'), button: { label: t('Push…'), action: 'push' } },
        { text: t('If the push is rejected, the server has commits you lack: press **Update** first, then push again.') },
      ],
    },
    {
      id: 'get',
      group: 'daily',
      title: t("Get teammates' changes (update)"),
      lead: t('Update downloads new commits from the server and brings them into your branch. Do it before starting work and before pushing.'),
      ops: ['fetch', 'updateMerge', 'updateRebase', 'updateBranch'],
      steps: [
        { text: t('Press **Update**. Uncommitted changes are put aside automatically and returned afterwards.'), button: { label: t('Update Project'), action: 'update' } },
        { text: t('The first time, choose how to combine: **Merge** is the safe default; **Rebase** keeps history a straight line.') },
        { text: t('If you and a teammate changed the same lines, you will be asked to resolve a conflict — see "Resolve conflicts".') },
      ],
      tips: [
        t('Just curious what is new? **Fetch** downloads the news without touching your files.'),
        t('Need the latest **main** while you work on another branch? Right-click it in the Log or in Branches → **Update**: it moves forward without switching branches.'),
      ],
    },
    {
      id: 'see',
      group: 'daily',
      title: t('See what changed, when and by whom'),
      lead: t('History answers three questions: what did I change now, what changed in this commit, and who wrote this line.'),
      ops: ['history', 'annotate'],
      steps: [
        { text: t('**My current changes:** click a file in the Commit view. Left — the last commit, right — your version.'), button: commitView },
        { text: t('**A commit:** click it in the Log; its files appear on the right. Click a file for the diff.'), button: logView },
        { text: t('**A file\'s history:** right-click the file in the editor or explorer → MegaGit → Show History.') },
        { text: t('**Who wrote this line:** right-click in the editor → MegaGit → Annotate with Git Blame.'), button: { label: t('Annotate Current File'), command: 'megagit.annotate' } },
      ],
    },
    {
      id: 'ignore',
      group: 'daily',
      title: t('Stop Git from showing a file (.gitignore)'),
      lead: t('Build output, logs, dependencies (node_modules) and personal settings should not be committed. List them in a file called .gitignore and Git will not show them any more.'),
      ops: ['ignore'],
      steps: [
        { text: t('In the Commit view, right-click a file or a folder → **Add to .gitignore…**. Several selected files work too.'), button: commitView },
        { text: t('Choose what to ignore: only this file or folder, anything with the same name wherever it is, all files with this extension, or the whole folder around it.') },
        { text: t('Commit the .gitignore file itself so the rule works for the whole team.') },
      ],
      tips: [t('.gitignore only affects files Git does not track yet. For a file that is already committed, MegaGit offers to take it out of the repository in the same step: it stays on your disk and leaves the repository with your next commit.')],
    },
    {
      id: 'new-task',
      group: 'branches',
      title: t('Start a new task (new branch)'),
      lead: t('A branch is a separate line of work. Do each task in its own branch: the main branch stays working, and you can switch between tasks freely.'),
      ops: ['newBranch'],
      steps: [
        { text: t('Update first, so the new branch starts from the latest version.'), button: { label: t('Update Project'), action: 'update' } },
        { text: t('Create the branch and give it a short name, e.g. feature/login-page.'), button: { label: t('New Branch…'), action: 'newBranch' } },
        { text: t('Work and commit as usual. The commits go to the new branch.') },
        { text: t('Push to publish the branch on the server.'), button: { label: t('Push…'), action: 'push' } },
      ],
    },
    {
      id: 'switch',
      group: 'branches',
      title: t('Switch to another branch (checkout)'),
      lead: t('Checkout makes the files in your folder look like another branch. No commits are changed.'),
      ops: ['checkout'],
      steps: [
        { text: t('Open Branches (click the branch name in the status bar).'), button: branches },
        { text: t('Choose the branch → **Checkout**. For a server branch (origin/…) a local copy is created automatically.') },
        { text: t('Uncommitted changes come with you. If they clash, MegaGit offers **Smart Checkout**: it stashes them, switches, and brings them back.') },
      ],
    },
    {
      id: 'merge',
      group: 'branches',
      title: t('Bring a finished branch into main (merge)'),
      lead: t('Merge adds all commits of one branch to another. You always merge INTO the branch you are on.'),
      ops: ['merge', 'mergeFf', 'deleteBranch'],
      steps: [
        { text: t('Checkout the branch that should receive the work (for example main).'), button: branches },
        { text: t('In Branches choose the finished branch → **Merge into current**.') },
        { text: t('The preview shows how many commits will arrive and whether a merge commit is needed.') },
        { text: t('Push the result. The finished branch can now be deleted — its commits live on in main.') },
      ],
      tips: [t('In many teams merging into main is done through a Pull / Merge Request on the server instead. Then you only push your branch.')],
    },
    {
      id: 'keep-fresh',
      group: 'branches',
      title: t('Bring fresh main into my branch (merge or rebase?)'),
      lead: t('While you work, main moves on. To get its new commits into your branch there are two ways. Both give the same files; they differ only in how history looks.'),
      ops: ['merge', 'rebase'],
      steps: [
        { text: t('**Merge main into your branch** — safe, nothing is rewritten, but adds a merge commit. Choose it if the branch is shared or you are unsure.') },
        { text: t('**Rebase your branch onto main** — history stays a straight line, but your commits are re-created. Choose it only for a branch that nobody else uses.') },
        { text: t('Open Branches, choose main, then the action you want.'), button: branches },
      ],
      tips: [t('Golden rule: never rebase commits that other people already have.')],
    },
    {
      id: 'cherry',
      group: 'branches',
      title: t('Take one commit from another branch (cherry-pick)'),
      lead: t('Sometimes you need a single fix from another branch, not the whole branch.'),
      ops: ['cherryPick'],
      steps: [
        { text: t('Checkout the branch that should receive the commit.') },
        { text: t('Find the commit in the Log (use the branch list on the left or the search).'), button: logView },
        { text: t('Right-click it → **Cherry-Pick**. A copy of the commit appears on your branch.') },
      ],
    },
    {
      id: 'pause',
      group: 'branches',
      title: t('Pause unfinished work (stash)'),
      lead: t('You are in the middle of something and must urgently switch. Stash puts your uncommitted changes on a shelf and gives you clean files.'),
      ops: ['stash', 'unstash'],
      steps: [
        { text: t('Stash your changes and add a note to recognise them later.'), button: { label: t('Stash Changes…'), action: 'stash' } },
        { text: t('Do the urgent work: switch branches, commit, come back.') },
        { text: t('Unstash → **Pop** to continue where you left off.'), button: { label: t('Unstash…'), action: 'unstash' } },
      ],
      tips: [t('Stashes are listed at the bottom of the Commit view under "Shelf".')],
    },
    {
      id: 'tags',
      group: 'branches',
      title: t('Mark a version (tag)'),
      lead: t('A tag is a permanent name for a commit — typically a release like v1.2.0.'),
      ops: ['tag'],
      steps: [{ text: t('In the Log right-click the commit → **New Tag…**. Tick "Push the tag" to share it.'), button: logView }],
    },
    {
      id: 'undo-commit',
      group: 'undo',
      title: t('Undo my last commit'),
      lead: t('The commit goes away but all its changes stay in your files, ticked. Nothing is lost.'),
      ops: ['undoCommit'],
      steps: [
        { text: t('Run Undo Commit.'), button: { label: t('Undo Last Commit…'), action: 'undoCommit' } },
        { text: t('Fix what you wanted and commit again. The old message is already in the message box.') },
      ],
      tips: [t('If the commit was already pushed, prefer "Revert Commit": it does not rewrite shared history.')],
    },
    {
      id: 'fix-message',
      group: 'undo',
      title: t('Fix a commit message or add a forgotten file'),
      lead: t('For the last commit use Amend. For an older commit use Edit Commit Message in the Log.'),
      ops: ['amend', 'reword'],
      steps: [
        { text: t('**Last commit:** in the Commit view tick **Amend**, correct the message and/or tick the forgotten file, press Amend Commit.'), button: commitView },
        { text: t('**Older commit:** in the Log right-click it → **Edit Commit Message…**'), button: logView },
      ],
      tips: [t('Both re-create the commit. If it was already pushed you will need a force push — avoid this on shared branches.')],
    },
    {
      id: 'discard',
      group: 'undo',
      title: t('Throw away my changes in a file (rollback)'),
      lead: t('Rollback returns a file to the state of the last commit. This is one of the few operations Git cannot undo — the preview always asks.'),
      ops: ['rollback'],
      steps: [
        { text: t('In the Commit view right-click the file (or several) → **Rollback…**'), button: commitView },
        { text: t('Check the list in the preview and confirm.') },
      ],
      tips: [t('Not sure? Stash instead: the changes go to the shelf and can be brought back.'), t('The editor\'s own Timeline (Local History) may still contain recent versions of a file.')],
    },
    {
      id: 'revert-pushed',
      group: 'undo',
      title: t('Undo a commit that is already pushed (revert)'),
      lead: t('Once teammates may have a commit, do not delete it. Revert adds a new commit that cancels its changes — safe for everybody.'),
      ops: ['revert'],
      steps: [
        { text: t('In the Log right-click the bad commit → **Revert Commit**.'), button: logView },
        { text: t('Push the new "Revert …" commit.') },
      ],
    },
    {
      id: 'remove-commits',
      group: 'undo',
      title: t('Remove or combine commits (drop, squash, reset)'),
      lead: t('These rewrite history. Use them freely on commits that are not pushed; avoid them on commits others may already have.'),
      ops: ['squash', 'drop', 'reset'],
      steps: [
        { text: t('**Combine:** select several commits in the Log (Ctrl or Shift + click) → right-click → **Squash Commits…**'), button: logView },
        { text: t('**Remove one:** right-click → **Drop Commit…**') },
        { text: t('**Go back to a commit:** right-click it → **Reset … to Here…** and choose what to do with the later changes.') },
      ],
      tips: [t('Every one of these can be undone with "Recover Earlier State".')],
    },
    {
      id: 'recover',
      group: 'undo',
      title: t('Get back something I lost'),
      lead: t('Git keeps a private journal (the "reflog") of every position your branch has been at, for about a month. Commits that seem lost after a reset, rebase, amend or deleted branch are almost always still there.'),
      ops: ['recover'],
      steps: [
        { text: t('Open the journal and find the moment before things went wrong.'), button: { label: t('Recover Earlier State…'), action: 'recover' } },
        { text: t('The preview shows which commits come back. Confirm.') },
      ],
      tips: [t('What Git cannot bring back: edits that were never committed or stashed and then rolled back or hard-reset.')],
    },
    {
      id: 'conflicts',
      group: 'trouble',
      title: t('Resolve conflicts'),
      lead: t('A conflict is not an error. It means two people (or two branches) changed the same lines, and Git asks you which result is right. Nothing is lost while you decide.'),
      ops: ['resolve', 'continueOp', 'abort'],
      steps: [
        { text: t('Open the Commit view. A banner shows what is in progress, and conflicted files are in the **Conflicts** group.'), button: commitView },
        { text: t('For each file press **Resolve**: the merge editor shows both versions and the result. Pick the lines to keep, or edit the result by hand.') },
        { text: t('Shortcut: right-click a file → **Accept Version from …** to take one side entirely.') },
        { text: t('When the Conflicts group is empty press **Continue** in the banner.') },
        { text: t('Lost? **Abort** returns everything to how it was before the operation started.') },
      ],
      tips: [t('During a rebase conflicts may appear several times, once per commit. Resolve and Continue each time.'), t('Make sure the project still builds before you continue: Git checks text, not meaning.')],
    },
    {
      id: 'rejected',
      group: 'trouble',
      title: t('Push was rejected'),
      lead: t('The server has commits that you do not have. Git refuses to push so that nobody\'s work is overwritten.'),
      ops: ['updateMerge', 'forcePush'],
      steps: [
        { text: t('Press **Update** to download the missing commits and combine them with yours.'), button: { label: t('Update Project'), action: 'update' } },
        { text: t('Push again.'), button: { label: t('Push…'), action: 'push' } },
      ],
      tips: [t('Only if you deliberately rewrote your own commits (amend, rebase, squash) on a branch nobody else uses: **Force Push** replaces the server branch with yours.')],
    },
    {
      id: 'protected',
      group: 'trouble',
      title: t('The server refuses pushes to the main branch'),
      lead: t('In many teams the main branch is protected (a "branch policy" in Azure DevOps, a "protected branch" in GitHub and GitLab): changes get into it only through a pull request that colleagues review.'),
      steps: [
        { text: t('Already committed to the protected branch? Move the commits to a new branch — the protected one returns to the state of the server.'), button: { label: t('Move Commits to a New Branch…'), action: 'moveToNewBranch' } },
        { text: t('Push the new branch.'), button: { label: t('Push…'), action: 'push' } },
        { text: t('Create a pull request: the page opens in the browser on the server of this repository.'), button: { label: t('Create Pull Request'), action: 'createPullRequest' } },
      ],
      tips: [t('Next time start with **New Branch** before the first commit: then there is nothing to move.')],
    },
    {
      id: 'worktrees',
      group: 'more',
      title: t('Two branches at once: worktrees'),
      lead: t('A worktree is one more folder of the same repository with another branch in it. An urgent fix or a look at a colleague\'s branch no longer interrupts your work: no stash, no switching back and forth.'),
      steps: [
        { text: t('Add a folder for a branch (an existing one or a new one). It appears next to the repository and opens in a new window.'), button: { label: t('Worktrees…'), action: 'worktrees' } },
        { text: t('Work there as usual: commit, push, update. Both folders share one history, so nothing is downloaded twice.') },
        { text: t('Done? Remove the folder from the same list. The branch and its commits stay.') },
      ],
      tips: [t('A branch can be open in one folder at a time. If checkout says the branch is used by a worktree, it is open in another folder.')],
    },
    {
      id: 'servers',
      group: 'more',
      title: t('Azure DevOps, GitHub, GitLab: several servers in one project'),
      lead: t('Every repository remembers its own server. The root may live in Azure DevOps and a nested repository on GitHub: MegaGit works out the server of each one from its address, so "Open on Server", links to lines and "Create Pull Request" always lead to the right place.'),
      steps: [
        { text: t('See or change the address of a repository.'), button: { label: t('Servers (Remotes)…'), action: 'remotes' } },
        { text: t('**Right-click a commit or a branch in the Log** to open it on its server or to copy a link for a colleague.'), button: logView },
        { text: t('**Sign-in is separate for every server.** Azure DevOps and GitHub each ask once and remember it (Git Credential Manager). If a password is asked, paste a Personal Access Token of that server.') },
        { text: t('**Your company runs its own server** under its own address? Tell MegaGit which product it is in the setting `megagit.servers`, for example `{ "git.company.com": "gitlab" }`. Azure DevOps Server is recognized by itself.') },
      ],
      tips: [
        t('In commit messages `#123` becomes a link: to a work item in Azure DevOps, to an issue or pull request on GitHub and GitLab.'),
        t('Azure DevOps accepts only RSA keys for SSH. If your key is of another type, use the HTTPS address.'),
      ],
    },
    {
      id: 'detached',
      group: 'trouble',
      title: t('It says "detached HEAD"'),
      lead: t('You checked out a specific commit or tag instead of a branch, so you are "not on any branch". Looking around is fine. But new commits made here belong to no branch and are easy to lose.'),
      ops: ['checkoutRevision'],
      steps: [
        { text: t('**Just looking:** checkout your branch again when you are done.'), button: branches },
        { text: t('**Want to keep changes made here:** create a branch right now — it will include your commits.'), button: { label: t('New Branch…'), action: 'newBranch' } },
      ],
    },
    {
      id: 'auth',
      group: 'trouble',
      title: t('The server asks for a password or denies access'),
      lead: t('Servers like GitHub and GitLab no longer accept your account password for Git. You sign in with a browser window, an access token, or an SSH key.'),
      steps: [
        { text: t('**HTTPS address (https://…):** install Git Credential Manager (included in Git for Windows). The first push opens a browser sign-in and remembers it.') },
        { text: t('**Asked for a password in the editor:** paste a Personal Access Token (create it in the server\'s account settings), not your account password.') },
        { text: t('**SSH address (git@…):** add your public SSH key in the server\'s account settings.') },
        { text: t('**Azure DevOps:** the token is created under User settings → Personal access tokens with the scope "Code: Read & write". The user name can be anything. A token is valid for one organization and expires — when access suddenly stops, create a new one.') },
        { text: t('Check the address of the server.'), button: { label: t('Servers (Remotes)…'), action: 'remotes' } },
      ],
    },
    {
      id: 'remote',
      group: 'trouble',
      title: t('Connect the repository to GitHub / GitLab'),
      lead: t('A repository created on your computer lives only there. To back it up and share it, connect it to an empty repository on a server.'),
      steps: [
        { text: t('Create a new empty repository on the server (without README) and copy its address.') },
        { text: t('Add the address here.'), button: { label: t('Servers (Remotes)…'), action: 'remotes' } },
        { text: t('Push. The branch is created on the server and connected to yours.'), button: { label: t('Push…'), action: 'push' } },
      ],
    },
    {
      id: 'multi',
      group: 'more',
      title: t('Work with several repositories at once'),
      lead: t('MegaGit finds every repository in the opened folder: the root one and nested ones. They are shown together and most actions work on all of them.'),
      steps: [
        { text: t('**Commit view:** each repository is a section. Tick files in several, write one message, press Commit — each repository gets its own commit.'), button: commitView },
        { text: t('**Log:** commits of all repositories in one list, coloured by repository. Use the Repository filter to focus.'), button: logView },
        { text: t('**Branches:** "Common branches" switch all repositories at once; New Branch can create it in several.'), button: branches },
        { text: t('**Update / Push / Fetch** in the toolbar work on all repositories; the same actions in a repository\'s "…" menu work on one.') },
      ],
      tips: [t('Nested repositories are hidden from the root repository\'s change list, so files never appear twice.'), t('Not all repositories found? Increase Settings → MegaGit → Scan Depth.')],
    },
    {
      id: 'glossary',
      group: 'more',
      title: t('Glossary: Git words in plain language'),
      lead: t('The same ideas have many names. Here is what they mean.'),
      terms: [
        [t('Repository (repo)'), t('A project folder plus its whole history, stored in the hidden .git folder.')],
        [t('Commit'), t('A saved snapshot of the project with a message, author and date. Has a unique ID (hash) like 3f2a9c1.')],
        [t('Branch'), t('A movable label pointing at a commit. New commits move the label forward. Creating a branch copies nothing.')],
        [t('HEAD'), t('"You are here": the commit (and usually the branch) your files currently show.')],
        [t('Remote / origin'), t('A copy of the repository on a server. "origin" is the default name of the server you cloned from.')],
        [t('origin/main'), t('Your computer\'s memory of where main was on the server at the last Fetch / Update.')],
        [t('Upstream (tracking) branch'), t('The server branch your local branch is connected to. Push and Update use it automatically.')],
        [t('Index / staging area'), t('The list of changes ticked for the next commit.')],
        [t('Working tree'), t('The actual files in your folder.')],
        [t('Fetch / Pull / Update'), t('Fetch downloads news. Pull = Fetch + bring them into your branch. MegaGit calls Pull "Update".')],
        [t('Merge'), t('Join two lines of history. May create a merge commit with two parents.')],
        [t('Fast-forward'), t('A merge where the branch simply moves forward because it had no commits of its own.')],
        [t('Rebase'), t('Re-create your commits on top of another commit, as if you had started from there.')],
        [t('Conflict'), t('Both sides changed the same lines; you decide the result.')],
        [t('Stash'), t('A shelf for uncommitted changes.')],
        [t('Tag'), t('A permanent name for a commit, e.g. a version.')],
        [t('Detached HEAD'), t('Your files show a commit directly, not through a branch.')],
        [t('Force push'), t('Overwrite the server branch with yours. Dangerous on shared branches.')],
        [t('Reflog'), t('Git\'s private journal of where your branches have been. The safety net behind "Recover Earlier State".')],
      ],
    },
  ];
}
