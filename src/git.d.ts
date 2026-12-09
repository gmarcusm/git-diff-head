// SPDX-FileCopyrightText: Microsoft Corporation
// SPDX-License-Identifier: MIT
/*---------------------------------------------------------------------------------------------
 *  Trimmed subset of the VS Code Git extension API (vscode.git).
 *  Full definitions: https://github.com/microsoft/vscode/blob/main/extensions/git/src/api/git.d.ts
 *--------------------------------------------------------------------------------------------*/
import { Uri, Event, Disposable } from 'vscode';

export interface Git {
  readonly path: string;
}

export const enum Status {
  INDEX_MODIFIED,
  INDEX_ADDED,
  INDEX_DELETED,
  INDEX_RENAMED,
  INDEX_COPIED,

  MODIFIED,
  DELETED,
  UNTRACKED,
  IGNORED,
  INTENT_TO_ADD,
  INTENT_TO_RENAME,
  TYPE_CHANGED,

  ADDED_BY_US,
  ADDED_BY_THEM,
  DELETED_BY_US,
  DELETED_BY_THEM,
  BOTH_ADDED,
  BOTH_DELETED,
  BOTH_MODIFIED
}

export interface Change {
  /** The working-tree (or otherwise "modified") resource. */
  readonly uri: Uri;
  /** The "original" resource (the ref side of the diff). */
  readonly originalUri: Uri;
  readonly renameUri: Uri | undefined;
  readonly status: Status;
}

export interface Commit {
  readonly hash: string;
  readonly message: string;
  readonly parents: string[];
}

export interface RepositoryState {
  readonly HEAD: { readonly commit?: string; readonly name?: string } | undefined;
  /** Unmerged (conflicted) files. */
  readonly mergeChanges: Change[];
  readonly indexChanges: Change[];
  readonly workingTreeChanges: Change[];
}

export interface RepositoryUIState {
  /** Whether this repository is the one focused in the Source Control view. */
  readonly selected: boolean;
}

export interface Repository {
  readonly rootUri: Uri;
  readonly state: RepositoryState;
  readonly ui: RepositoryUIState;

  getCommit(ref: string): Promise<Commit>;
  /** Refresh `state` from `git status`. */
  status(): Promise<void>;

  diffWithHEAD(): Promise<Change[]>;
  diffWith(ref: string): Promise<Change[]>;
  diffWith(ref: string, path: string): Promise<string>;
  diffIndexWith(ref: string): Promise<Change[]>;
  diffBetween(ref1: string, ref2: string): Promise<Change[]>;
  diffBetween(ref1: string, ref2: string, path: string): Promise<string>;

  show(ref: string, path: string): Promise<string>;
}

export interface API {
  readonly state: 'uninitialized' | 'initialized';
  readonly onDidChangeState: Event<'uninitialized' | 'initialized'>;
  readonly repositories: Repository[];
  getRepository(uri: Uri): Repository | null;
  toGitUri(uri: Uri, ref: string): Uri;
}

export interface GitExtension {
  readonly enabled: boolean;
  readonly onDidChangeEnablement: Event<boolean>;
  getAPI(version: 1): API;
}
