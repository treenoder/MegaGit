# MegaGit

A fast, complete Git client for **VS Code, Cursor** and other VS Code–based editors — built so that even someone who has never used Git knows what will happen before pressing a button.

*Русская версия — [ниже](#megagit-по-русски).*

## What you get

| | |
|---|---|
| **Commit view** (side bar, `Alt+0`) | Changed files of all repositories in one tree. Tick what goes into the commit, click to see the diff, write the message, *Commit* or *Commit and Push*. Shelf (stashes), amend, rollback, conflict resolution with a 3‑way merge editor. *Add to .gitignore* for a file, a folder or a selection: just this one, or the same name wherever it is. A diff says in its title and inside each side what the side is: “Before: Last commit”, “After: Your file”. |
| **Log** (bottom panel, `Alt+9`) | Commit graph, branches tree, details with changed files. Search by text or commit ID; filter by branch, author, date, repository, file. Right‑click a commit: cherry‑pick, revert, reset, undo, edit message, squash, drop, new branch/tag, patch. Right‑click a branch: checkout, merge, rebase, update (also a branch you are not on), compare, rename, delete. |
| **Branches** (status bar, ``Alt+` ``) | Checkout (with “smart checkout” that carries your edits along), new branch, merge, rebase, rename, delete, compare, push, tags. |
| **Multi‑repository projects** | A root repository plus repositories in sub‑folders and submodules are found automatically. One commit message commits to every repository with ticked files; Update / Push / Fetch work on all of them; a branch that exists in several repositories is switched everywhere at once; the Log shows all histories merged by time, colour‑coded by repository. |
| **Guidance everywhere** | Every operation has a **before / after picture**, a list of what will really happen in *your* repository (“2 commits will leave branch main…”), the Git command that will run, and how to undo it. Hover any button for the same explanation. |
| **“I want to…” Guide** | Recipes by intention (“undo my last commit”, “get teammates’ changes”, “Git says *rejected* — what now?”) with buttons that perform the steps. |
| **Interactive tutorial** | 20 short hands‑on lessons, from the first commit to conflicts, “push rejected”, squash and multi‑repository work. You do every task yourself in the real Commit view, Log and Branches; steps tick themselves off when they are really done. Each lesson builds a throwaway practice project (a sandbox) outside your workspace: your own repositories are hidden and untouched, any lesson can be restarted or picked by topic, and the sandbox is deleted without a trace when you exit. |
| **Partial commit** | The arrow next to a changed file shows its changes block by block, each with its own tick box: commit one fix now, the rest later. The same tick boxes are in the diff editor, on every changed block: click the box at the start of a block to tick or untick it (`Alt+X` does the same from the keyboard). |
| **The AI agent of your IDE** | The ✨ button in the commit box writes the commit message with the AI your editor already has, following the rules you keep in settings (language, format, ticket numbers…). Where the IDE gives extensions a model (VS Code with Copilot), the text appears in the box in one click; in Cursor a ready request opens in the agent chat — press Enter, and the message the agent writes lands in the commit box. *Resolve with Agent* on a conflict opens the chat with a request that names the files, both sides and what must not be done; you check the result and finish the operation yourself. Nothing is sent, committed or continued on its own. |
| **GitHub, Azure DevOps, GitLab, Bitbucket** | *Open on Server* and *Copy Link* for commits, branches, files and selected lines; *Create Pull Request* right after a push; `#123` in messages is a link. The server is worked out **per repository**, so a root in Azure DevOps with nested repositories on GitHub is one project. A protected main branch is explained, and your commits move to a new branch with a pull request in two clicks. |
| **History tools** | Interactive rebase in one screen (reorder, squash, reword, drop), history of the selected lines, search for the commit that added or removed a piece of code, one file from another commit or branch, conflict prediction before merge / rebase / update. |
| **Always up to date** | Quiet background fetch keeps the "new commits on the server" counters true; the author of the current line is shown at its end. |
| **Worktrees** | A second folder of the same repository for another branch: an urgent fix without stashing. |
| **Safety net** | *Undo* buttons after risky operations, *Recover Earlier State* (reflog made human), deleted‑branch restore, force push only “with lease”. |
| **Also** | Annotate (blame) in the editor, file history, compare with last commit, password / passphrase prompts, Git command log. |

## Fast on modest hardware

- No runtime dependencies, one small bundle; nothing is loaded until the editor has started.
- Lists and the graph are virtualized: a log of 35 000 commits opens in ~0.1 s and scrolls with ~30 rows in the DOM.
- History is loaded in pages; status is refreshed only for the repository that changed, and only while a MegaGit view is visible.
- Projects with dozens of nested repositories: Git is asked through a bounded queue (never more processes than the machine can take), changed files come before branch lists, and what was seen last time is shown at once and re‑checked — every repository shows a spinner until Git has confirmed it. Nothing is committed or changed from remembered data: actions wait for the real answer.

## Install

Build the package (see below) or take `megagit-<version>.vsix`, then:

- **Cursor / VS Code:** `Ctrl+Shift+P` → *Extensions: Install from VSIX…* → choose the file,
- or from a terminal: `cursor --install-extension megagit-0.2.1.vsix` (`code --install-extension …` for VS Code).

Requires Git 2.30 or newer on the machine.

## First steps

1. Click the MegaGit icon in the activity bar. On the first run choose how much explanation you want — *I am new to Git* shows a preview before every operation.
2. No repository yet? Press **Create Repository**. Otherwise tick files, write a message, press **Commit**.
3. `Alt+9` opens the Log. The **?** button opens the Guide.
4. New to Git? Run **MegaGit: Open the Interactive Tutorial** (also in the **⋯** menu of the Commit view and on the welcome card).

## Settings

| Setting | Meaning |
|---|---|
| `megagit.language` | `en` (default) or `ru`. |
| `megagit.guidance` | `full` — preview every operation; `risky` — only history‑changing ones; `minimal` — only destructive ones. |
| `megagit.updateMethod` | `ask`, `merge` or `rebase` for *Update Project*. |
| `megagit.scanDepth` | How deep to look for nested repositories (default 3). |
| `megagit.ignoredRepositories` | Folders that should not be treated as repositories. |
| `megagit.untrackedFiles` | `all`, `normal` (folders as one line) or `no` — for huge projects. |
| `megagit.logOrder` | `date` (fastest) or `topo`. |
| `megagit.gitPath` | Path to Git if it is not in `PATH`. |
| `megagit.autoFetch` | Background fetch every N minutes (default 10, `0` = off). Never asks for a password. |
| `megagit.inlineBlame` | Show the author and commit of the current line at its end (default on). |
| `megagit.diffSideNotes` | Write inside each side of a diff what it is: "Before: Last commit", "After: Your file" (default on). |
| `megagit.ai.commitMessagePrompt` | Your rules for AI‑written commit messages: language, structure, length, prefixes. |
| `megagit.ai.commitMessageVia` | `auto` (a model if the IDE gives one to extensions, otherwise the agent chat), `model` or `agent`. |
| `megagit.ai.model` | Part of the name of the model to prefer (for example `mini` or `claude`), when the IDE offers several. |
| `megagit.ai.conflictPrompt` | Your own rules added to the *Resolve with Agent* request. |
| `megagit.servers` | Product of your own Git servers by host name, e.g. `{ "git.company.com": "gitlab" }`. Azure DevOps Server, GitHub, GitLab and Bitbucket are recognized by themselves. |

## Development

```
npm install
npm run build        # dist/extension.js + webview bundle
npm test             # core tests on real temporary repositories
npm run typecheck
npm run l10n         # checks that every UI string has a Russian translation
npm run package      # megagit-<version>.vsix
```

- `src/core` — Git layer, operations, guide content. No dependency on VS Code.
- `src/core/tutorial` — the interactive tutorial: sandbox, engine and lessons (`lessons/*.ts`). A lesson is a `setup` that builds its start state plus steps with a `check` (what must be true in the sandbox) and a `solve` (the reference solution, also used by “do it for me” and by the tests).
- `src/ext` — the VS Code glue (views, commands, status bar, askpass).
- `src/web` — the webview UI (one bundle for Commit, Log, Guide and dialogs).
- `dev/harness.ts` — runs the same UI in a plain browser against real repositories:
  `node dev/fixture.mjs demo && npm run harness -- demo/shop`, then open http://localhost:4173.
- Press `F5` in VS Code / Cursor to launch the extension in a development window.

---

# MegaGit по‑русски

Быстрый и полноценный Git‑клиент для **VS Code, Cursor** и других редакторов на базе VS Code. Сделан так, чтобы даже человек, который никогда не видел Git, знал, что произойдёт, ещё до нажатия кнопки.

Язык интерфейса по умолчанию — английский. Русский включается в настройках: `megagit.language` → `ru`.

## Что внутри

- **Окно коммита** (боковая панель, `Alt+0`): изменённые файлы всех репозиториев одним деревом. Отмечаете галочками, что войдёт в коммит, кликом открываете дифф, пишете сообщение — «Закоммитить» или «Закоммитить и отправить». Полка (stash), amend, откат, разрешение конфликтов в трёхстороннем редакторе.
- **Лог** (нижняя панель, `Alt+9`): граф коммитов, дерево веток, детали с изменёнными файлами. Поиск по тексту и ID, фильтры по ветке, автору, дате, репозиторию, файлу. Правый клик по коммиту: cherry‑pick, revert, reset, отмена, правка сообщения, squash, drop, новая ветка или тег, патч. Правый клик по ветке: переключиться, слить, перебазировать, обновить (в том числе ветку, в которой вы сейчас не находитесь), сравнить, переименовать, удалить.
- **Ветки** (статус‑бар, ``Alt+` ``): переключение (с «умным» переносом ваших правок), создание, слияние, перебазирование, переименование, удаление, сравнение, теги.
- **Проекты из нескольких репозиториев**: корневой репозиторий плюс репозитории в подпапках и сабмодули находятся автоматически. Одно сообщение коммитит во все репозитории с отмеченными файлами; «Обновить», Push и Fetch работают сразу по всем; общую ветку можно переключить везде одним действием; лог показывает все истории вместе, с цветовой меткой репозитория.
- **Подсказки везде**: у каждой операции есть картинка **«сейчас / после»**, список того, что реально произойдёт именно в вашем репозитории, команда Git, которая будет выполнена, и способ отмены. То же самое — при наведении на любую кнопку.
- **Гайд «Я хочу…»**: рецепты по намерению («отменить последний коммит», «получить изменения коллег», «Git пишет rejected — что делать?») с кнопками, которые выполняют шаги.
- **Интерактивный туториал**: 20 коротких практических уроков — от первого коммита до конфликтов, «push rejected», squash и работы с несколькими репозиториями. Каждое задание вы выполняете сами в настоящих окнах MegaGit, а шаги отмечаются автоматически, когда действительно сделаны. Для урока создаётся одноразовый учебный проект (песочница) вне вашей рабочей папки: ваши репозитории скрыты и не затрагиваются, любой урок можно начать заново или выбрать по теме, а при выходе песочница удаляется без следа. Команда: «MegaGit: Открыть интерактивный туториал».
- **Частичный коммит**: стрелка рядом с изменённым файлом раскрывает его изменения по блокам, у каждого своя галочка — можно закоммитить одну правку, а остальное оставить на потом. Те же галочки стоят и в самом диффе, у каждого изменённого блока: блок отмечается ссылкой во всплывающей подсказке, клавишей `Alt+X` или правым кликом по номеру строки.
- **ИИ‑агент вашей IDE**: кнопка ✨ в поле сообщения пишет сообщение коммита силами ИИ, который уже есть в редакторе, по правилам из настроек (язык, формат, номера задач…). Там, где IDE даёт расширениям модель (VS Code с Copilot), текст появляется в поле в один клик; в Cursor готовый запрос открывается в чате агента — остаётся нажать Enter, и написанное агентом сообщение попадает в поле коммита. «Разрешить с агентом» при конфликте открывает чат с запросом, где названы файлы, обе стороны и то, чего делать нельзя; результат вы проверяете и операцию завершаете сами. Само ничего не отправляется, не коммитится и не продолжается.
- **GitHub, Azure DevOps, GitLab, Bitbucket**: «Открыть на сервере» и «Копировать ссылку» для коммита, ветки, файла и выделенных строк; «Создать pull request» сразу после отправки ветки; `#123` в сообщениях — ссылка. Сервер определяется **для каждого репозитория отдельно**: корень в Azure DevOps и вложенные репозитории на GitHub работают как один проект. Если главная ветка защищена политикой, MegaGit объяснит отказ и в два клика перенесёт коммиты в новую ветку с pull request.
- **Работа с историей**: интерактивный rebase в одном окне (порядок, объединение, сообщения, удаление), история выделенных строк, поиск коммита, в котором появился или исчез кусок кода, один файл из другого коммита или ветки, предсказание конфликтов перед merge / rebase / обновлением.
- **Всегда актуально**: тихий фоновый fetch обновляет счётчики новых коммитов на сервере; в конце текущей строки показан её автор и коммит.
- **Worktrees**: вторая папка того же репозитория для другой ветки — срочная правка без откладывания текущей работы.
- **Страховка**: кнопки «Отменить» после рискованных операций, «Восстановить прежнее состояние» (reflog человеческим языком), восстановление удалённой ветки.
- **Ещё**: аннотации (blame) в редакторе, история файла, сравнение с последним коммитом, запрос пароля, журнал команд Git.

## Скорость

Без внешних зависимостей, один небольшой бандл. Списки и граф виртуализированы: лог на 35 000 коммитов открывается примерно за 0,1 с. История подгружается страницами; статус обновляется только у изменившегося репозитория и только когда окно MegaGit видно. В проектах с десятками вложенных репозиториев Git опрашивается через ограниченную очередь, сначала изменённые файлы, потом ветки; увиденное в прошлый раз показывается сразу и перепроверяется — у репозитория крутится индикатор, пока Git не подтвердил его состояние. По запомненным данным ничего не меняется: действия ждут настоящего ответа Git.

## Установка

`Ctrl+Shift+P` → *Extensions: Install from VSIX…* → выбрать `megagit-<версия>.vsix`,
или в терминале: `cursor --install-extension megagit-0.2.1.vsix`.

Нужен установленный Git 2.30 или новее.

## Лицензия

MIT
