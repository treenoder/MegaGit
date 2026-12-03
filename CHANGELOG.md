# Changelog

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
