// SPDX-FileCopyrightText: 2026 Guillermo Marcus
// SPDX-License-Identifier: MIT

import * as vscode from 'vscode';
import { Status } from './git';
import type { API, GitExtension, Repository } from './git';

// Well-known git empty-tree object (git hash-object -t tree /dev/null). The Git
// extension's file-system provider returns empty content for this ref, which we
// use for the missing side of added/deleted files.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('gitDiffHead.showDiff', () => showDiff('HEAD')),
    vscode.commands.registerCommand('gitDiffHead.showDiffN', () => showDiffN())
  );
}

export function deactivate(): void {
  /* nothing to clean up */
}

/** Prompt for N, then diff HEAD~N against the working tree. */
async function showDiffN(): Promise<void> {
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
  if (input === undefined) {
    return; // cancelled
  }
  await showDiff(`HEAD~${Number(input.trim())}`);
}

/** Open a multi-file diff of <ref> vs. the working tree (staged + unstaged). */
async function showDiff(ref: string): Promise<void> {
  const api = await getGitApi();
  if (!api) {
    return;
  }

  const repo = pickRepository(api);
  if (!repo) {
    vscode.window.showErrorMessage('Git Diff HEAD: no Git repository found in this workspace.');
    return;
  }

  let changes;
  try {
    changes = await repo.diffWith(ref);
  } catch {
    vscode.window.showErrorMessage(
      `Git Diff HEAD: could not diff against ${ref}. That commit may not exist.`
    );
    return;
  }

  if (!changes || changes.length === 0) {
    vscode.window.showInformationMessage(`Git Diff HEAD: no changes since ${ref}.`);
    return;
  }

  // vscode.changes expects [labelUri, originalUri (left), modifiedUri (right)].
  // diffWith() returns plain file:// URIs for both sides, so we point the
  // "original" side at the ref via a git: URI; the working tree (staged +
  // unstaged) stays as the file:// URI. Added/deleted files use the empty tree
  // for their missing side.
  const resources = changes.map((c) => {
    const original =
      c.status === Status.INDEX_ADDED
        ? api.toGitUri(c.uri, EMPTY_TREE)
        : api.toGitUri(c.originalUri, ref);
    const modified = c.status === Status.DELETED ? api.toGitUri(c.uri, EMPTY_TREE) : c.uri;
    return [c.uri, original, modified];
  });

  try {
    await vscode.commands.executeCommand('vscode.changes', `Git Diff ${ref}`, resources);
  } catch {
    vscode.window.showErrorMessage(
      'Git Diff HEAD: failed to open the multi-file diff view. ' +
        'This feature needs VS Code 1.85 or newer.'
    );
  }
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
