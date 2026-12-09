// SPDX-FileCopyrightText: 2026 Guillermo Marcus
// SPDX-License-Identifier: MIT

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

/** Build a command handler that asks for a ref (and a target, if not fixed), then opens the diff. */
function diffCommand(promptRef: RefPrompt, target?: Target): () => Promise<void> {
  return async () => {
    const api = await getGitApi();
    if (!api) {
      return;
    }

    const repo = pickRepository(api);
    if (!repo) {
      vscode.window.showErrorMessage('Git Diff HEAD: no Git repository found in this workspace.');
      return;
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

  // Pin the diff to the resolved commit so the view stays valid even if the ref
  // moves or disappears (e.g. MERGE_HEAD once the merge is committed).
  let hash: string;
  try {
    hash = (await repo.getCommit(ref)).hash;
  } catch {
    vscode.window.showErrorMessage(
      `Git Diff HEAD: could not resolve ${ref}. That ref may not exist.`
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
        ? `Git Diff HEAD: no staged changes since ${ref}.`
        : `Git Diff HEAD: no changes since ${ref}.`;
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
    await vscode.commands.executeCommand('vscode.changes', `Git Diff ${label}`, resources);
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

/** Pick the repository for the active editor, else the only/first repository. */
function pickRepository(api: API): Repository | undefined {
  const activeUri = vscode.window.activeTextEditor?.document.uri;
  if (activeUri) {
    const repo = api.getRepository(activeUri);
    if (repo) {
      return repo;
    }
  }
  return api.repositories[0];
}
