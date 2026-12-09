<!--
SPDX-FileCopyrightText: 2026 Guillermo Marcus
SPDX-License-Identifier: MIT
-->

# Git Diff HEAD

A minimal VS Code extension that shows the equivalent of CLI `git diff HEAD` —
your staged and unstaged edits (tracked files only) — in VS Code's native
**multi-file diff editor**, with its built-in file-to-file and change-to-change
navigation. Other commands reach further back with `git diff HEAD~N`, compare
against special refs such as `MERGE_HEAD`, or show only staged changes like
`git diff --cached`.

It relies entirely on the built-in Git extension (`vscode.git`) and has **no
runtime dependencies**.

## Usage

- **Git Diff HEAD: Show Diff (HEAD)** — quick mode. Keybinding: `Ctrl+Alt+D`
  (macOS: `Cmd+Alt+D`). Compares `HEAD` against your working tree: your
  uncommitted staged + unstaged changes, just like `git diff HEAD`.
- **Git Diff HEAD: Show Diff (HEAD~N…)** — prompts for `N` and compares
  `HEAD~N` against your working tree (e.g. `N=1` is `git diff HEAD~`), so it
  also includes the last `N` commits along with your uncommitted changes.
  Keybinding: `Ctrl+Alt+Shift+D` (macOS: `Cmd+Alt+Shift+D`).
- **Git Diff HEAD: Show Staged Diff (HEAD)** — compares `HEAD` against the
  index, like `git diff --cached` (`--staged` is the same option). Unstaged
  edits are not included. During a merge conflict, conflicted files have no
  staged version yet, so they are left out and a notification says how many.
- **Git Diff HEAD: Show Staged Diff (HEAD~N…)** — prompts for `N` and runs the
  equivalent of `git diff --cached HEAD~N`.
- **Git Diff HEAD: Show Diff (MERGE_HEAD, ORIG_HEAD…)** — picks one of the
  special refs git writes during merges, resets, fetches, cherry-picks, reverts
  and rebases (`MERGE_HEAD`, `ORIG_HEAD`, `FETCH_HEAD`, `CHERRY_PICK_HEAD`,
  `REVERT_HEAD`, `REBASE_HEAD`) and compares it against your working tree. Only
  the refs that currently exist are offered.
- **Git Diff HEAD: Show Diff…** — the general form. First pick the base ref:
  `HEAD`, `HEAD~N…`, any existing special HEAD, or **Custom ref…** (any branch,
  tag, SHA or revision such as `origin/main`). Then choose **Working tree**
  (`git diff REF`) or **Staged** (`git diff --cached REF`).

The new commands have no default keybindings; bind them under
**Preferences: Open Keyboard Shortcuts** if you use them often.

The ref is resolved to a commit when the diff opens, so the view keeps working
even if the ref later moves or disappears (for example, `MERGE_HEAD` after the
merge is committed).

Untracked files are not shown, same as the CLI.

### Which repository is diffed

To choose the repository explicitly, right-click a folder or file in the
Explorer and use the **Git Diff HEAD** submenu. The commands there diff the
repository containing what you clicked, so with several worktrees side by side
you can right-click a worktree's root folder. If you click inside a submodule,
the submodule is used. VS Code doesn't let extensions see the Explorer
selection, so selecting a folder and then using a keybinding does not work.

From the Command Palette or a keybinding, with several repositories open
(multiple folders, worktrees, or submodules), the commands pick one this way:

- If the active editor's file belongs to exactly one repository, that one is
  used.
- Otherwise you are asked, with repositories that have uncommitted changes
  listed first. If the active file is inside nested repositories (such as a
  submodule inside a worktree), only those are offered.

The Source Control view's selection is shown in the picker but not used on its
own, because VS Code marks a repository as selected even if you never chose
one.

The diff title then names the repository, e.g.
`Git Diff HEAD — <repo>/<worktree-name>`.

## Requirements

- VS Code 1.85 or newer (for the multi-file diff editor).
- The built-in Git extension enabled.

## Development

Node is only needed to build. This repo compiles with plain `tsc`:

```bash
npm install
npm run compile
```

Press `F5` in VS Code to launch an Extension Development Host and try the command.

### Packaging a local `.vsix`

Build an installable package with [`vsce`](https://github.com/microsoft/vscode-vsce):

```bash
npx @vscode/vsce package
```

This compiles and writes `git-diff-head-<version>.vsix` (the version comes from
`package.json`). Install it from the Extensions panel → `⋯` → **Install from
VSIX…**, or from the command line:

```bash
code --install-extension git-diff-head-<version>.vsix
```

## License

[MIT](LICENSE) © Guillermo Marcus.
