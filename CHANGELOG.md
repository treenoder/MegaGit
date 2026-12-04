# Changelog

## 0.3.7

- **Fixed: "MegaGit could not draw this view. t is not iterable" in the Log.** When a window was busy for more than 8 seconds while it started, MegaGit took the Log for a view that had not started and loaded it again; the answers to the first page then arrived in the second one and were taken for its own, so the Log got something else in place of its commits. A page now accepts only the answers to its own requests.
- A view that did start is no longer loaded again after such a busy start: the requests it has already sent are served first.

## 0.3.6

- **A diff says what each side is.** The title of the tab names both sides in words, from left to right: `app.ts (Last commit → Your file)`, `app.ts (1a2b3c4d: before → after)` for a commit in the Log, `app.ts (main ↔ Your file)` for a comparison with a branch. Inside the diff each side carries a note — "Before: Last commit" on the left, "After: Your file" on the right; an empty side says why it is empty ("Before: no such file", "After: the file is deleted"). The notes can be turned off with `megagit.diffSideNotes`.
- **Add to .gitignore for any file, folder or selection of the Commit view**, not only for one new file. The choice: only this file or folder, the same name wherever it is (`debug.log`, `node_modules/`), all files with the extension, the folder around it. Several selected files get a line each, or one line by name or extension.
- **Files that are already in the repository can be ignored too.** .gitignore alone does not hide them, so MegaGit shows which files will stop being tracked and takes them out of the repository in the same step. They stay on your disk; the notification has *Undo*.

## 0.3.5

- **The hint of the status bar stays open under the mouse.** The list of repositories in it can be scrolled now: the hint used to close the moment the mouse moved onto it, and was drawn again on every re‑read. The list is compact (a repository per line), a repository name opens its branches, and the hint ends with links to Branches, Commit and the Log.
- **A view that stays empty loads itself again.** IDEs sometimes leave a webview empty when it is created while the window is busy. A Commit or Log view that is on screen and has asked for nothing in 8 seconds is loaded again (twice at most); its first request is repeated until it is answered, and "Looking for repositories…" is shown meanwhile instead of nothing.
- A fault in a view is shown in the view, with *Load Again*, and written to the log, instead of leaving the view empty.
- New command *MegaGit: Copy Diagnostics (for a Problem Report)*, also in the "…" menu of the views: what MegaGit sees in this window (IDE, repositories, branches, counters, faults of the views) goes to the clipboard. Nothing of the files' content is in it.

## 0.3.4

- **The tick box in the diff can be clicked.** It moved from the margin, where editors do not tell extensions about clicks, to the start of the first line of the block: one click ticks the block, one more unticks it, and the cursor stays where it was. A click on the line number, the link in the hover and `Alt+X` work as before.

## 0.3.3

- **Much less work in the background, and no more flickering spinners.**
  - MegaGit re‑reads a repository only when something that matters to Git has changed. Files an IDE keeps writing inside `.git` (Cursor's own index, the file‑system monitor), growing logs and build output in ignored folders no longer cause a re‑read.
  - A routine re‑read is silent: the spinner and the progress line appear only for the first read and for the Refresh button, and the list of changes is redrawn only when it has really changed.
  - MegaGit does not re‑read a repository in answer to its own operation, and a burst of file changes is answered after at most 1.5 seconds instead of waiting for silence.
- **A slow server does not hold up local work.** Fetch and push wait in a queue of their own: ticking, committing and switching branches go on while the network is busy.
- **Tick boxes in the diff answer at once.** A tick made in the Commit view or in the diff is drawn immediately and confirmed by Git afterwards. The marks are no longer lost when several updates come one after another.
- **A click on the line number next to a tick box ticks that block.** (Editors still do not let extensions make the box in the margin itself clickable.) The hover with the *Tick* / *Untick* link no longer flickers.
- **Rollback shows what will be rolled back**: for every file, the lines you added (they will be deleted) and the lines you removed or changed (they will come back).
- Ticking or unticking many files at once is one Git command.
- Before a commit only the repositories that have ticked files are re‑read.

## 0.3.2

- **Update a branch you are not on.** Right‑click a branch in the Log or in Branches → *Update*: its new commits are downloaded and the branch moves forward to them, while you stay on your current branch and your files are not touched. If the branch has commits of its own and the server has new ones, MegaGit says so and offers *Checkout and Update*; a branch that is open in another folder or was deleted on the server is explained as well. The notification has *Undo*.
- Cherry‑pick of several commits is one operation now: after a conflict, *Continue* goes on with the remaining commits (they used to be silently left out) and *Abort* takes back all of them. If the stopped commit is made by hand in the Commit view, the banner still offers to continue the rest.
- Removing a locked worktree works (Git wants `--force` twice).
- Push understands a server whose name contains a slash and a branch that follows a local branch.
- A re‑scan of the project that starts while repositories are still being read no longer leaves the new list with no status.
- A preview dialog replaced by a newer one is taken away instead of staying on screen, and no longer reacts to Enter / Esc.
- The hover of the blame annotation shows the author's name as plain text and can run only its own "Show this commit in Log" link.

## 0.3.1

- Wording of the description, the guide and the settings.

## 0.3.0

- **Commit message by the AI of your IDE.** The ✨ button in the commit box (command *MegaGit: Write the Commit Message with AI*) writes the message for the ticked changes, following your own rules from `megagit.ai.commitMessagePrompt`. Where the IDE gives extensions a model (VS Code with Copilot) the text appears in the box; where it does not (Cursor), a ready request opens in the agent chat — you send it, the agent saves the message to a file hidden from Git, and MegaGit moves it into the commit box. Nothing is committed for you. `megagit.ai.commitMessageVia` chooses the way, `megagit.ai.model` the model.
- **Resolve with Agent.** On a merge, rebase or cherry‑pick that stopped on conflicts — a button in the banner and in the menu of a conflicted file. The agent chat opens with a request that names the files, what is being merged into what, which side is which in the markers, and forbids `git add` / `--continue` / `--abort`: you check the result and finish the operation yourself. Your own rules: `megagit.ai.conflictPrompt`. In an IDE without an agent chat the request is copied to the clipboard.
- **Tick boxes in the diff.** Every changed block of a file opened from the Commit view has a tick box in the margin, ticked or empty, on both sides of the diff. To tick or untick a block: the link in its hover, `Alt+X` with the cursor on the change, right‑click on the line number, the editor menu or the button in the editor title. (Editors do not let extensions make the margin itself clickable.)
- **Faster and clearer loading of projects with many repositories.**
  - Git is asked through a bounded queue instead of all repositories at once, and changed files are read before branch lists, so the Commit view fills in sooner on a weak machine.
  - A repository whose changes are not known yet says "Reading changes…" instead of "No changes"; a repository that is being read shows a spinner, and a thin progress line runs under the toolbar while anything is being read.
  - What was seen when the window was last open is shown at once and re‑checked. Committing, ticking and other actions wait for the real answer from Git, so nothing is ever done from remembered data.
  - A routine re‑scan that finds the same repositories no longer re‑reads everything.
- The list of changes keeps its place in a low side bar: the welcome card and the banners scroll instead of pushing it out.

## 0.2.1

- Partial commit: the changes ticked in the Commit view are now marked in the diff editor too — a tick box in the margin and a blue bar along the lines, on both sides of the diff (removed lines on the left, added lines on the right). Unticked changes stay unmarked, so it is visible at a glance what goes into the next commit.

## 0.2.0

- **Partial commit.** The arrow next to a changed file opens its changes block by block, each with its own tick box: commit one fix and leave the rest of the file for the next commit.
- **Pages on the server and pull requests.** *Open on GitHub / Azure DevOps / GitLab…* and *Copy Link* for a commit, a branch, a file or the selected lines; *Create Pull Request* in the branch menu and as a button right after pushing a feature branch. `#123` in commit messages becomes a link to the issue, work item or pull request.
- **Azure DevOps, and several servers in one project.** Every repository gets its own server from its address, so a root in Azure DevOps with nested repositories on GitHub works as one project. All address forms are understood (`dev.azure.com`, `*.visualstudio.com`, SSH `v3/…`, Azure DevOps Server on your own host); self‑hosted servers can be named in `megagit.servers`. Sign‑in questions say what this particular server expects (a Personal Access Token and where to create it).
- **Protected branches.** When the server refuses a direct push (Azure DevOps branch policy, protected branch in GitHub / GitLab), MegaGit explains it and offers *Move Commits to a New Branch…*: the commits go to a new branch, the protected one returns to the server's state, the new branch is pushed and the pull request page opens.
- **Background fetch** (`megagit.autoFetch`, every 10 minutes by default): the "↓ new commits" counters stay true without pressing Fetch. It never asks for a password, runs one repository at a time and only while the window is in use.
- **Author of the current line** at the end of the line (`megagit.inlineBlame`): who changed it, when and in which commit; hover for details and a link to the commit in the Log.
- **Conflict prediction.** The previews of Merge, Rebase and Update say for certain whether conflicts will happen and in which files (the merge is tried in memory, nothing is touched). Needs Git 2.38+.
- **One file from another commit or branch.** In the Log: *Get This Version of the File…*, *Compare This Version with My File*, *Take Back the Changes of This File…*. For a file in the editor or Explorer: *Compare with Branch or Tag…*, *Get This File from Branch or Tag…*.
- **History of selected lines** (editor menu) and **search in changed code** (the `</>` switch in the Log's search box): finds the commits where a piece of code appeared or disappeared.
- **Interactive rebase in one screen** (*Rework Commits from Here…* in the Log, or *Rework Unpushed Commits…*): reorder commits, join them, edit messages and remove commits in one go, with Undo afterwards.
- **Worktrees**: a second folder of the same repository for another branch — an urgent fix without stashing. Add, open in a new window, remove.

- Interactive tutorial for beginners (command **MegaGit: Open the Interactive Tutorial**, also on the welcome card, in the Guide and in the **⋯** menu of the views). 20 hands‑on lessons in 6 chapters: first steps, undoing mistakes, branches, working with a server, fixing history, several repositories. Take them in order or pick any topic — every lesson builds its own start state.
  - Practice happens in the real Commit view, Log and Branches on a throwaway project (a sandbox) kept outside the workspace. While a lesson is open MegaGit shows only that project, so your own repositories cannot be touched.
  - Steps are verified by what actually happened in the sandbox repository; a stuck step can be done for you, a lesson can be restarted, progress can be reset.
  - Exiting the tutorial (or closing the window) deletes the sandbox; nothing is written to Git configuration, settings or recent commit messages.

## 0.1.2

- Status bar: besides the branch (click — Branches popup) there are two more shortcuts. `↓1 ↑2` — commits to get / to send, click runs Update (or Push when there is nothing to get). The commit icon with a number — changed files, click opens the Commit view; it turns into a red warning while there are conflicts.

## 0.1.1

- Tooltips with before/after pictures no longer get cut off in a narrow side bar or a low panel: the card is limited to the view's size, is placed above or below a menu when there is no room beside it, and drops the secondary paragraphs before it would cover the menu.
- The "Commit and Push…" button and the guide link wrap instead of being clipped in a narrow side bar.
- Smaller bundles (UTF-8 instead of escaped text).

## 0.1.0

First version.

- Commit view with tick boxes, multi-repository commit, shelf (stashes), amend, rollback, conflict resolution.
- Log with commit graph, branches tree, details, search and filters; commit actions (cherry-pick, revert, reset, undo, edit message, squash, drop, patch).
- Branches popup: checkout (smart checkout), new, merge, rebase, rename, delete, compare, tags; checkout of a common branch in all repositories.
- Update / Push / Fetch for one or all repositories.
- Before/after previews, rich tooltips, the "I want to…" Guide, Undo buttons, Recover Earlier State.
- Annotate (blame), file history, compare with last commit.
- English and Russian interface.
