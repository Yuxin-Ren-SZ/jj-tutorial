// Core data model. The object store (commits) is append-only, like jj's.
// Each operation records a View (heads, @, bookmarks); undo/op restore
// swaps the View, never the store.

/** A side of a conflict: file contents, or null if the file is absent. */
export type Term = string | null;

/** jj-style conflict: adds[0] - removes[0] + adds[1] - removes[1] + … */
export interface Merge {
  removes: Term[];
  adds: Term[];
}

export type FileValue = string | Merge;
export type Tree = Readonly<Record<string, FileValue>>;

export interface Commit {
  readonly commitId: string;
  readonly changeId: string;
  readonly parents: readonly string[];
  readonly description: string;
  readonly tree: Tree;
  readonly author: string;
  readonly timestamp: number; // ms since epoch (simulated clock)
  /** Commits this one was rewritten from (for evolog). */
  readonly predecessors: readonly string[];
}

export interface View {
  /** Commit heads (ids). Visible commits = ancestors of heads, @ and all refs. */
  readonly heads: readonly string[];
  /** Working-copy commit id (@). */
  readonly wc: string;
  /** Local bookmarks: name -> commit id. */
  readonly bookmarks: Readonly<Record<string, string>>;
  /** Remote-tracking bookmarks as seen at last fetch/push: "name@origin" -> commit id. */
  readonly remoteBookmarks: Readonly<Record<string, string>>;
  /** Names of bookmarks tracked against origin. */
  readonly tracked: readonly string[];
}

export interface Operation {
  readonly id: string;
  readonly description: string;
  readonly args: string;
  readonly time: number;
  readonly view: View;
  /** Index of the previous op in the "logical" chain (undo walks this). */
  readonly prevLogical: number | null;
  readonly kind: 'normal' | 'undo' | 'redo';
}

/** The simulated `origin` remote. Not part of the op log (undo can't un-push). */
export interface RemoteState {
  bookmarks: Record<string, string>;
}

export function isMerge(v: FileValue | undefined): v is Merge {
  return typeof v === 'object' && v !== null;
}
