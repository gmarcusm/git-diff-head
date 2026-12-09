// SPDX-FileCopyrightText: 2026 Guillermo Marcus
// SPDX-License-Identifier: MIT

import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { Status } from './git';
import type { API, Commit, GitExtension, Repository } from './git';

// Well-known git empty-tree object (git hash-object -t tree /dev/null). The Git
// extension's file-system provider returns empty content for this ref, which we
// use for the missing side of added/deleted files.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// In the Git extension's file-system provider, the empty ref means the index.
const INDEX_REF = '';

// Refs git writes during specific operations; each exists only while relevant.
const SPECIAL_HEADS = [
  'MERGE_HEAD',
  'ORIG_HEAD',
  'FETCH_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD'
];

/** What the ref is compared against: `git diff REF` or `git diff --cached REF`. */
type Target = 'worktree' | 'index';

/** Asks the user for a ref; undefined means cancelled. */
type RefPrompt = (repo: Repository) => Promise<string | undefined>;

export function activate(context: vscode.ExtensionContext): void {
  const head: RefPrompt = async () => 'HEAD';
  context.subscriptions.push(
    vscode.commands.registerCommand('gitDiffHead.showDiff', diffCommand(head, 'worktree')),
    vscode.commands.registerCommand('gitDiffHead.showDiffN', diffCommand(promptHeadN, 'worktree')),
    vscode.commands.registerCommand('gitDiffHead.showStagedDiff', diffCommand(head, 'index')),
    vscode.commands.registerCommand('gitDiffHead.showStagedDiffN', diffCommand(promptHeadN, 'index')),
    vscode.commands.registerCommand(
      'gitDiffHead.showDiffSpecialHead',
      diffCommand(pickSpecialHead, 'worktree')
    ),
    vscode.commands.registerCommand('gitDiffHead.showDiffPick', diffCommand(pickAnyRef))
  );
}

export function deactivate(): void {
  /* nothing to clean up */
}

/**
 * Build a command handler that asks for a ref (and a target, if not fixed), then opens the diff.
 * From the Explorer context menu, VS Code passes the clicked resource, which picks the repository.
 */
function diffCommand(
  promptRef: RefPrompt,
  target?: Target
): (resource?: unknown) => Promise<void> {
  return async (resource?: unknown) => {
    const api = await getGitApi();
    if (!api) {
      return;
    }

    if (api.repositories.length === 0) {
      vscode.window.showErrorMessage('Git Diff HEAD: no Git repository found in this workspace.');
      return;
    }

    let repo: Repository | undefined;
    if (resource instanceof vscode.Uri) {
      repo = innermostRepository(api.repositories, resource);
      if (!repo) {
        vscode.window.showErrorMessage(
          `Git Diff HEAD: ${path.basename(resource.fsPath)} is not inside a Git repository.`
        );
        return;
      }
    } else {
      repo = await pickRepository(api);
      if (!repo) {
        return;
      }
    }

    const ref = await promptRef(repo);
    if (ref === undefined) {
      return;
    }

    const chosenTarget = target ?? (await pickTarget(ref));
    if (chosenTarget === undefined) {
      return;
    }

    await showDiff(api, repo, ref, chosenTarget);
  };
}

/** Prompt for N and return `HEAD~N`. */
async function promptHeadN(): Promise<string | undefined> {
  const input = await vscode.window.showInputBox({
    title: 'Git Diff HEAD~N',
    prompt: 'Show changes since HEAD~N (commits back). Enter N.',
    value: '1',
    validateInput: (v) => {
      const n = Number(v.trim());
      return Number.isInteger(n) && n >= 1
        ? undefined
        : 'Enter a positive integer (1, 2, 3, …).';
    }
  });
  return input === undefined ? undefined : `HEAD~${Number(input.trim())}`;
}

/** Prompt for any ref git understands (branch, tag, SHA, revision expression). */
async function promptCustomRef(): Promise<string | undefined> {
  const input = await vscode.window.showInputBox({
    title: 'Git Diff: custom ref',
    prompt: 'Enter a branch, tag, commit SHA, or revision (e.g. origin/main, v1.0, HEAD@{1}).',
    validateInput: (v) => (v.trim() ? undefined : 'Enter a ref.')
  });
  return input === undefined ? undefined : input.trim();
}

/** Return the special HEADs that currently resolve in this repository, in SPECIAL_HEADS order. */
async function findSpecialHeads(repo: Repository): Promise<{ name: string; commit: Commit }[]> {
  const found = await Promise.all(
    SPECIAL_HEADS.map(async (name) => {
      try {
        return { name, commit: await repo.getCommit(name) };
      } catch {
        return undefined;
      }
    })
  );
  return found.filter((h): h is { name: string; commit: Commit } => h !== undefined);
}

function specialHeadItem(name: string, commit: Commit): vscode.QuickPickItem {
  return {
    label: name,
    description: commit.hash.slice(0, 8),
    detail: commit.message.split('\n')[0]
  };
}

/** Let the user pick one of the special HEADs that currently exist. */
async function pickSpecialHead(repo: Repository): Promise<string | undefined> {
  const heads = await findSpecialHeads(repo);
  if (heads.length === 0) {
    vscode.window.showInformationMessage(
      `Git Diff HEAD: none of ${SPECIAL_HEADS.join(', ')} exist in this repository right now.`
    );
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    heads.map((h) => specialHeadItem(h.name, h.commit)),
    { title: 'Git Diff: special HEAD', placeHolder: 'Compare the working tree against…' }
  );
  return picked?.label;
}

/** Let the user pick HEAD, HEAD~N, an existing special HEAD, or a custom ref. */
async function pickAnyRef(repo: Repository): Promise<string | undefined> {
  type RefItem = vscode.QuickPickItem & { resolve?: () => Promise<string | undefined> };

  const items: RefItem[] = [
    { label: 'HEAD', description: 'latest commit', resolve: async () => 'HEAD' },
    { label: 'HEAD~N…', description: 'N commits back', resolve: promptHeadN }
  ];

  const heads = await findSpecialHeads(repo);
  if (heads.length > 0) {
    items.push({ label: 'Special HEADs', kind: vscode.QuickPickItemKind.Separator });
    for (const h of heads) {
      items.push({ ...specialHeadItem(h.name, h.commit), resolve: async () => h.name });
    }
  }

  items.push(
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    { label: 'Custom ref…', description: 'branch, tag, SHA, or revision', resolve: promptCustomRef }
  );

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Git Diff: base ref',
    placeHolder: 'Compare against…'
  });
  return picked?.resolve?.();
}

/** Ask whether to compare the ref with the working tree or with the index. */
async function pickTarget(ref: string): Promise<Target | undefined> {
  const items: (vscode.QuickPickItem & { target: Target })[] = [
    {
      label: 'Working tree',
      description: `git diff ${ref}`,
      detail: 'Staged and unstaged changes',
      target: 'worktree'
    },
    {
      label: 'Staged',
      description: `git diff --cached ${ref}`,
      detail: 'Only changes in the index (--cached / --staged)',
      target: 'index'
    }
  ];
  const picked = await vscode.window.showQuickPick(items, {
    title: `Git Diff ${ref}: compare with`,
    placeHolder: 'Compare against the working tree or the index?'
  });
  return picked?.target;
}

/**
 * Open a multi-file diff of <ref> vs. the working tree (`git diff REF`) or
 * vs. the index (`git diff --cached REF`).
 */
async function showDiff(api: API, repo: Repository, ref: string, target: Target): Promise<void> {
  const label = target === 'index' ? `--cached ${ref}` : ref;
  // With several repositories open, always say which one was diffed.
  const repoName = api.repositories.length > 1 ? repoLabel(repo) : undefined;
  const inRepo = repoName ? ` in ${repoName}` : '';

  // Pin the diff to the resolved commit so the view stays valid even if the ref
  // moves or disappears (e.g. MERGE_HEAD once the merge is committed).
  let hash: string;
  try {
    hash = (await repo.getCommit(ref)).hash;
  } catch {
    vscode.window.showErrorMessage(
      `Git Diff HEAD: could not resolve ${ref}${inRepo}. That ref may not exist.`
    );
    return;
  }

  let changes;
  try {
    changes = target === 'index' ? await repo.diffIndexWith(hash) : await repo.diffWith(hash);
  } catch {
    vscode.window.showErrorMessage(`Git Diff HEAD: git diff ${label} failed.`);
    return;
  }

  // `git diff --cached` lists unmerged paths, but the Git extension's index diff
  // drops them (they have no single staged version), so point them out instead.
  const conflictHint = target === 'index' ? await conflictedFilesHint(repo) : undefined;

  if (!changes || changes.length === 0) {
    const none =
      target === 'index'
        ? `Git Diff HEAD: no staged changes since ${ref}${inRepo}.`
        : `Git Diff HEAD: no changes since ${ref}${inRepo}.`;
    vscode.window.showInformationMessage(conflictHint ? `${none} ${conflictHint}` : none);
    return;
  }

  if (conflictHint) {
    vscode.window.showInformationMessage(`Git Diff HEAD: ${conflictHint}`);
  }

  // vscode.changes expects [labelUri, originalUri (left), modifiedUri (right)].
  // The diff APIs return plain file:// URIs for both sides, so we point the
  // "original" side at the commit via a git: URI. The "modified" side is the
  // working-tree file:// URI, or a git: URI for the index in staged mode.
  // Added/deleted files use the empty tree for their missing side.
  const resources = changes.map((c) => {
    const original =
      c.status === Status.INDEX_ADDED
        ? api.toGitUri(c.uri, EMPTY_TREE)
        : api.toGitUri(c.originalUri, hash);
    const modified =
      c.status === Status.DELETED
        ? api.toGitUri(c.uri, EMPTY_TREE)
        : target === 'index'
          ? api.toGitUri(c.uri, INDEX_REF)
          : c.uri;
    return [c.uri, original, modified];
  });

  try {
    const title = repoName ? `Git Diff ${label} — ${repoName}` : `Git Diff ${label}`;
    await vscode.commands.executeCommand('vscode.changes', title, resources);
  } catch {
    vscode.window.showErrorMessage(
      'Git Diff HEAD: failed to open the multi-file diff view. ' +
        'This feature needs VS Code 1.85 or newer.'
    );
  }
}

/** Describe the conflicted files a staged diff leaves out, or undefined if there are none. */
async function conflictedFilesHint(repo: Repository): Promise<string | undefined> {
  try {
    await repo.status();
  } catch {
    // Fall back to the last known state.
  }
  const n = repo.state.mergeChanges.length;
  if (n === 0) {
    return undefined;
  }
  return (
    `${n} conflicted file${n === 1 ? ' is' : 's are'} not shown; ` +
    'resolve and stage them to include them in the staged diff.'
  );
}

/** Resolve the Git extension API, waiting for it to finish initializing if needed. */
async function getGitApi(): Promise<API | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!extension) {
    vscode.window.showErrorMessage('Git Diff HEAD: the built-in Git extension is not available.');
    return undefined;
  }

  const exports = extension.isActive ? extension.exports : await extension.activate();
  if (!exports.enabled) {
    vscode.window.showErrorMessage('Git Diff HEAD: Git is disabled (git.enabled is false).');
    return undefined;
  }

  const api = exports.getAPI(1);
  if (api.state === 'initialized') {
    return api;
  }

  // Wait (briefly) for repositories to be discovered.
  await new Promise<void>((resolve) => {
    const disposable = api.onDidChangeState((state) => {
      if (state === 'initialized') {
        disposable.dispose();
        resolve();
      }
    });
    setTimeout(() => {
      disposable.dispose();
      resolve();
    }, 5000);
  });
  return api;
}

/**
 * Choose the repository to diff: the active editor's repository if exactly one
 * repository contains the file, otherwise ask. When the active file is inside
 * nested repositories (e.g. a submodule), only those are offered.
 * Returns undefined if the user cancels.
 *
 * The Source Control view's selection is not used to decide: VS Code marks a
 * repository as selected even if the user never picked one.
 */
async function pickRepository(api: API): Promise<Repository | undefined> {
  const repos = api.repositories;
  if (repos.length <= 1) {
    return repos[0];
  }

  const activeUri = vscode.window.activeTextEditor?.document.uri;
  const containing =
    activeUri && (activeUri.scheme === 'file' || activeUri.scheme === 'git')
      ? repos.filter((r) => isInside(activeUri.fsPath, r.rootUri.fsPath))
      : [];
  if (containing.length === 1) {
    return containing[0];
  }

  return quickPickRepository(containing.length > 1 ? containing : repos);
}

/** The deepest repository containing the resource, e.g. a submodule rather than its parent. */
function innermostRepository(repos: Repository[], resource: vscode.Uri): Repository | undefined {
  return repos
    .filter((r) => isInside(resource.fsPath, r.rootUri.fsPath))
    .sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)[0];
}

// Same rule as the Git extension: paths are case-insensitive on macOS and Windows.
const caseInsensitivePaths = process.platform === 'darwin' || process.platform === 'win32';

function normalizePath(p: string): string {
  const normalized = path.normalize(caseInsensitivePaths ? p.toLowerCase() : p);
  return normalized.length > 1 && normalized.endsWith(path.sep)
    ? normalized.slice(0, -1)
    : normalized;
}

/** Whether `file` is `root` or inside it. */
function isInside(file: string, root: string): boolean {
  const f = normalizePath(file);
  const r = normalizePath(root);
  return f === r || f.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** Number of distinct files with staged, unstaged, or conflicted changes. */
function changedFileCount(repo: Repository): number {
  const { indexChanges, workingTreeChanges, mergeChanges } = repo.state;
  const files = new Set(
    [...indexChanges, ...workingTreeChanges, ...mergeChanges].map((c) => c.uri.toString())
  );
  return files.size;
}

/** Ask which repository to diff, listing those with uncommitted changes first. */
async function quickPickRepository(repos: Repository[]): Promise<Repository | undefined> {
  const home = os.homedir();
  const items = repos
    .map((repo, index) => ({ repo, index, changes: changedFileCount(repo) }))
    .sort((a, b) => b.changes - a.changes || a.index - b.index)
    .map(({ repo, changes }) => {
      const dir = path.dirname(repo.rootUri.fsPath);
      const changeText =
        changes === 0
          ? 'No uncommitted changes'
          : `${changes} file${changes === 1 ? '' : 's'} with uncommitted changes`;
      return {
        label: path.basename(repo.rootUri.fsPath),
        description: isInside(dir, home) ? `~${dir.slice(home.length)}` : dir,
        detail: repo.ui.selected ? `${changeText} · selected in Source Control` : changeText,
        repo
      };
    });
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Git Diff: repository',
    placeHolder: 'Which repository?',
    matchOnDescription: true
  });
  return picked?.repo;
}

/** Short name for a repository, e.g. `sionna-rk/srk_main_2026.w49`. */
function repoLabel(repo: Repository): string {
  const root = repo.rootUri.fsPath;
  return `${path.basename(path.dirname(root))}/${path.basename(root)}`;
}
