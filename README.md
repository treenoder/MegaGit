# MegaGit

A fast, complete Git client for **VS Code, Cursor** and other VS Code–based editors, in the style of the JetBrains IDEs — built so that even someone who has never used Git knows what will happen before pressing a button.

*Русская версия — [ниже](#megagit-по-русски).*

## What you get

| | |
|---|---|
| **Commit view** (side bar, `Alt+0`) | Changed files of all repositories in one tree. Tick what goes into the commit, click to see the diff, write the message, *Commit* or *Commit and Push*. Shelf (stashes), amend, rollback, conflict resolution with a 3‑way merge editor. |
| **Log** (bottom panel, `Alt+9`) | Commit graph, branches tree, details with changed files. Search by text or commit ID; filter by branch, author, date, repository, file. Right‑click a commit: cherry‑pick, revert, reset, undo, edit message, squash, drop, new branch/tag, patch. |
| **Branches** (status bar, ``Alt+` ``) | Checkout (with “smart checkout” that carries your edits along), new branch, merge, rebase, rename, delete, compare, push, tags. |
| **Multi‑repository projects** | A root repository plus repositories in sub‑folders (for example `repos/*`) and submodules are found automatically. One commit message commits to every repository with ticked files; Update / Push / Fetch work on all of them; a branch that exists in several repositories is switched everywhere at once; the Log shows all histories merged by time, colour‑coded by repository. |
| **Guidance everywhere** | Every operation has a **before / after picture**, a list of what will really happen in *your* repository (“2 commits will leave branch main…”), the Git command that will run, and how to undo it. Hover any button for the same explanation. |
| **“I want to…” Guide** | Recipes by intention (“undo my last commit”, “get teammates’ changes”, “Git says *rejected* — what now?”) with buttons that perform the steps. |
| **Safety net** | *Undo* buttons after risky operations, *Recover Earlier State* (reflog made human), deleted‑branch restore, force push only “with lease”. |
| **Also** | Annotate (blame) in the editor, file history, compare with last commit, password / passphrase prompts, Git command log. |

## Fast on modest hardware

- No runtime dependencies, one small bundle; nothing is loaded until the editor has started.
- Lists and the graph are virtualized: a log of 35 000 commits opens in ~0.1 s and scrolls with ~30 rows in the DOM.
- History is loaded in pages; status is refreshed only for the repository that changed, and only while a MegaGit view is visible.

## Install

Build the package (see below) or take `megagit-<version>.vsix`, then:

- **Cursor / VS Code:** `Ctrl+Shift+P` → *Extensions: Install from VSIX…* → choose the file,
- or from a terminal: `cursor --install-extension megagit-0.1.0.vsix` (`code --install-extension …` for VS Code).

Requires Git 2.30 or newer on the machine.

## First steps

1. Click the MegaGit icon in the activity bar. On the first run choose how much explanation you want — *I am new to Git* shows a preview before every operation.
2. No repository yet? Press **Create Repository**. Otherwise tick files, write a message, press **Commit**.
3. `Alt+9` opens the Log. The **?** button opens the Guide.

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
- `src/ext` — the VS Code glue (views, commands, status bar, askpass).
- `src/web` — the webview UI (one bundle for Commit, Log, Guide and dialogs).
- `dev/harness.ts` — runs the same UI in a plain browser against real repositories:
  `node dev/fixture.mjs demo && npm run harness -- demo/shop`, then open http://localhost:4173.
- Press `F5` in VS Code / Cursor to launch the extension in a development window.

---

# MegaGit по‑русски

Быстрый и полноценный Git‑клиент для **VS Code, Cursor** и других редакторов на базе VS Code — в духе клиента из IDE JetBrains. Сделан так, чтобы даже человек, который никогда не видел Git, знал, что произойдёт, ещё до нажатия кнопки.

Язык интерфейса по умолчанию — английский. Русский включается в настройках: `megagit.language` → `ru`.

## Что внутри

- **Окно коммита** (боковая панель, `Alt+0`): изменённые файлы всех репозиториев одним деревом. Отмечаете галочками, что войдёт в коммит, кликом открываете дифф, пишете сообщение — «Закоммитить» или «Закоммитить и отправить». Полка (stash), amend, откат, разрешение конфликтов в трёхстороннем редакторе.
- **Лог** (нижняя панель, `Alt+9`): граф коммитов, дерево веток, детали с изменёнными файлами. Поиск по тексту и ID, фильтры по ветке, автору, дате, репозиторию, файлу. Правый клик по коммиту: cherry‑pick, revert, reset, отмена, правка сообщения, squash, drop, новая ветка или тег, патч.
- **Ветки** (статус‑бар, ``Alt+` ``): переключение (с «умным» переносом ваших правок), создание, слияние, перебазирование, переименование, удаление, сравнение, теги.
- **Проекты из нескольких репозиториев**: корневой репозиторий плюс репозитории в подпапках (например, `repos/*`) и сабмодули находятся автоматически. Одно сообщение коммитит во все репозитории с отмеченными файлами; «Обновить», Push и Fetch работают сразу по всем; общую ветку можно переключить везде одним действием; лог показывает все истории вместе, с цветовой меткой репозитория.
- **Подсказки везде**: у каждой операции есть картинка **«сейчас / после»**, список того, что реально произойдёт именно в вашем репозитории, команда Git, которая будет выполнена, и способ отмены. То же самое — при наведении на любую кнопку.
- **Гайд «Я хочу…»**: рецепты по намерению («отменить последний коммит», «получить изменения коллег», «Git пишет rejected — что делать?») с кнопками, которые выполняют шаги.
- **Страховка**: кнопки «Отменить» после рискованных операций, «Восстановить прежнее состояние» (reflog человеческим языком), восстановление удалённой ветки.
- **Ещё**: аннотации (blame) в редакторе, история файла, сравнение с последним коммитом, запрос пароля, журнал команд Git.

## Скорость

Без внешних зависимостей, один небольшой бандл. Списки и граф виртуализированы: лог на 35 000 коммитов открывается примерно за 0,1 с. История подгружается страницами; статус обновляется только у изменившегося репозитория и только когда окно MegaGit видно.

## Установка

`Ctrl+Shift+P` → *Extensions: Install from VSIX…* → выбрать `megagit-<версия>.vsix`,
или в терминале: `cursor --install-extension megagit-0.1.0.vsix`.

Нужен установленный Git 2.30 или новее.

## Лицензия

MIT
