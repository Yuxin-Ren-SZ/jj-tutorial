// Session = object store + operation log + simulated remote.
// Tx = a transaction that rewrites commits and auto-rebases descendants.
import { IdGen, ROOT_CHANGE_ID, ROOT_COMMIT_ID } from './ids';
import type { Commit, Operation, RemoteState, Tree, View } from './model';
import { hasConflict, mergeTrees, treeEq } from './tree';

export class JjError extends Error {
  constructor(
    message: string,
    public hints: string[] = [],
  ) {
    super(message);
  }
}

export const START_TIME = Date.UTC(2026, 0, 15, 10, 0, 0);

export interface SessionOptions {
  seed?: number;
  user?: string;
  /** Create a simulated origin remote. */
  remote?: boolean;
}

export class Session {
  store = new Map<string, Commit>();
  ops: Operation[] = [];
  /** Index (into ops) of the op whose view is current, in the logical (undo) chain. */
  logicalHead = 0;
  redoStack: number[] = [];
  remote: RemoteState | null;
  /** commit id -> id of the operation that created it (for evolog). */
  commitOp = new Map<string, string>();
  /** Pending working-copy files edited by the shell (null = in sync with @). */
  workdir: Record<string, string> | null = null;
  ids: IdGen;
  clock = START_TIME;
  user: string;

  constructor(opts: SessionOptions = {}) {
    this.ids = new IdGen(opts.seed ?? 42);
    this.user = opts.user ?? 'learner@example.com';
    this.remote = opts.remote ? { bookmarks: {} } : null;
    const root: Commit = {
      commitId: ROOT_COMMIT_ID,
      changeId: ROOT_CHANGE_ID,
      parents: [],
      description: '',
      tree: {},
      author: '',
      timestamp: 0,
      predecessors: [],
    };
    this.store.set(root.commitId, root);
    const wc: Commit = {
      commitId: this.ids.commitId(),
      changeId: this.ids.changeId(),
      parents: [root.commitId],
      description: '',
      tree: {},
      author: this.user,
      timestamp: this.clock,
      predecessors: [],
    };
    this.store.set(wc.commitId, wc);
    this.ops.push({
      id: this.ids.opId(),
      description: 'add workspace \'default\'',
      args: 'jj git init',
      time: this.clock,
      view: { heads: [wc.commitId], wc: wc.commitId, bookmarks: {}, remoteBookmarks: {}, tracked: [] },
      prevLogical: null,
      kind: 'normal',
    });
  }

  get headOp(): Operation {
    return this.ops[this.ops.length - 1];
  }
  get view(): View {
    return this.headOp.view;
  }

  tick(): number {
    this.clock += 60_000;
    return this.clock;
  }

  get(id: string): Commit {
    const c = this.store.get(id);
    if (!c) throw new Error(`unknown commit ${id}`);
    return c;
  }

  get root(): Commit {
    return this.get(ROOT_COMMIT_ID);
  }

  // ----- graph queries (relative to a view) ---------------------------------

  /** Visible commits in topological order, parents before children. */
  visible(view: View = this.view): Commit[] {
    const seen = new Set<string>();
    const order: Commit[] = [];
    const visit = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const c = this.get(id);
      for (const p of c.parents) visit(p);
      order.push(c);
    };
    // Sort heads by creation so the result is stable.
    const created = [...this.store.keys()];
    const roots = new Set([...view.heads, view.wc, ...Object.values(view.bookmarks), ...Object.values(view.remoteBookmarks)]);
    const heads = [...roots].sort((a, b) => created.indexOf(a) - created.indexOf(b));
    for (const h of heads) visit(h);
    return order;
  }

  visibleIds(view: View = this.view): Set<string> {
    return new Set(this.visible(view).map((c) => c.commitId));
  }

  children(id: string, view: View = this.view): Commit[] {
    return this.visible(view).filter((c) => c.parents.includes(id));
  }

  ancestors(ids: Iterable<string>): Set<string> {
    const out = new Set<string>();
    const stack = [...ids];
    while (stack.length) {
      const id = stack.pop()!;
      if (out.has(id)) continue;
      out.add(id);
      stack.push(...this.get(id).parents);
    }
    return out;
  }

  descendants(ids: Iterable<string>, view: View = this.view): Set<string> {
    const out = new Set<string>(ids);
    for (const c of this.visible(view)) if (c.parents.some((p) => out.has(p))) out.add(c.commitId);
    return out;
  }

  /** Tree of the (auto-merged) parents. */
  parentTree(parents: readonly string[]): Tree {
    if (!parents.length) return {};
    let acc = this.get(parents[0]).tree;
    for (let i = 1; i < parents.length; i++) {
      const base = this.mergeBase(parents.slice(0, i), parents[i]);
      acc = mergeTrees(base ? this.get(base).tree : {}, acc, this.get(parents[i]).tree);
    }
    return acc;
  }

  mergeBase(left: readonly string[], right: string): string | null {
    const a = this.ancestors(left);
    const common = [...this.ancestors([right])].filter((x) => a.has(x));
    if (!common.length) return null;
    // Pick the newest common ancestor (latest in creation order) that is a head of the set.
    const created = [...this.store.keys()];
    common.sort((x, y) => created.indexOf(y) - created.indexOf(x));
    return common[0];
  }

  isEmpty(c: Commit): boolean {
    if (c.commitId === ROOT_COMMIT_ID) return true;
    return treeEq(c.tree, this.parentTree(c.parents));
  }

  isConflicted(c: Commit): boolean {
    return hasConflict(c.tree);
  }

  /** trunk(): main/master/trunk @origin if present, else root. */
  trunk(view: View = this.view): string {
    for (const n of ['main', 'master', 'trunk']) {
      const t = view.remoteBookmarks[`${n}@origin`];
      if (t) return t;
    }
    return ROOT_COMMIT_ID;
  }

  immutableHeads(view: View = this.view): string[] {
    const heads = [this.trunk(view)];
    for (const [k, v] of Object.entries(view.remoteBookmarks)) {
      const name = k.slice(0, k.lastIndexOf('@'));
      if (!view.tracked.includes(name)) heads.push(v);
    }
    return heads;
  }

  immutableSet(view: View = this.view): Set<string> {
    const s = this.ancestors(this.immutableHeads(view));
    s.add(ROOT_COMMIT_ID);
    return s;
  }

  bookmarksAt(id: string, view: View = this.view): string[] {
    return Object.entries(view.bookmarks)
      .filter(([, v]) => v === id)
      .map(([k]) => k)
      .sort();
  }

  /** Bookmark labels like jj log shows: "main*", "main@origin". */
  bookmarkLabels(id: string, view: View = this.view): string[] {
    const out: string[] = [];
    for (const name of this.bookmarksAt(id, view)) {
      const remote = view.remoteBookmarks[`${name}@origin`];
      const ahead = view.tracked.includes(name) && remote !== undefined && remote !== id;
      out.push(ahead ? `${name}*` : name);
    }
    for (const [k, v] of Object.entries(view.remoteBookmarks).sort()) {
      if (v !== id) continue;
      const name = k.slice(0, k.lastIndexOf('@'));
      if (view.bookmarks[name] === id && view.tracked.includes(name)) continue;
      out.push(k);
    }
    return out;
  }

  // ----- operations -----------------------------------------------------------

  tx(): Tx {
    return new Tx(this);
  }

  recordOp(view: View, description: string, args: string, kind: Operation['kind'] = 'normal', created: string[] = []): Operation {
    const op: Operation = {
      id: this.ids.opId(),
      description,
      args,
      time: this.tick(),
      view,
      prevLogical: kind === 'normal' ? this.logicalHead : null,
      kind,
    };
    this.ops.push(op);
    for (const c of created) this.commitOp.set(c, op.id);
    if (kind === 'normal') {
      this.logicalHead = this.ops.length - 1;
      this.redoStack = [];
    }
    return op;
  }

  /** Make `view` current via an op that is not part of the logical chain. */
  restoreTo(view: View, description: string, args: string, kind: 'undo' | 'redo'): Operation {
    return this.recordOp(view, description, args, kind);
  }

  opById(prefix: string): number {
    const matches = this.ops.map((o, i) => [o, i] as const).filter(([o]) => o.id.startsWith(prefix));
    if (matches.length === 0) throw new JjError(`No operation ID matching "${prefix}"`);
    if (matches.length > 1) throw new JjError(`Operation ID prefix "${prefix}" is ambiguous`);
    return matches[0][1];
  }
}

interface MutView {
  heads: Set<string>;
  wc: string;
  bookmarks: Record<string, string>;
  remoteBookmarks: Record<string, string>;
  tracked: string[];
}

export interface NewCommitArgs {
  parents: readonly string[];
  tree?: Tree;
  description?: string;
  changeId?: string;
  author?: string;
  predecessors?: readonly string[];
}

export class Tx {
  view: MutView;
  readonly base: View;
  /** old commit id -> replacement ids ([] = abandoned). */
  rewritten = new Map<string, string[]>();
  abandonedBookmarkPolicy = new Map<string, 'delete' | 'parent'>();
  /** Where refs (bookmarks, @) on an old commit should go, overriding resolve(). */
  refTarget = new Map<string, string>();
  /** Commits rewritten explicitly by the command (not counted as "rebased"). */
  explicit = new Set<string>();
  created: string[] = [];
  rebasedCount = 0;

  constructor(public s: Session) {
    this.base = s.view;
    this.view = {
      heads: new Set(this.base.heads),
      wc: this.base.wc,
      bookmarks: { ...this.base.bookmarks },
      remoteBookmarks: { ...this.base.remoteBookmarks },
      tracked: [...this.base.tracked],
    };
  }

  /** The view as it stands now (heads not yet normalized). */
  snapshotView(): View {
    return { ...this.view, heads: [...this.view.heads] };
  }

  get(id: string): Commit {
    return this.s.get(id);
  }

  assertMutable(ids: Iterable<string>): void {
    const imm = this.s.immutableSet(this.snapshotView());
    const bad = [...ids].filter((id) => imm.has(id));
    if (!bad.length) return;
    const c = this.get(bad[0]);
    if (c.commitId === ROOT_COMMIT_ID) throw new JjError('The root commit 000000000000 is immutable');
    throw new JjError(`Commit ${c.commitId.slice(0, 12)} is immutable`, [
      `Could not modify commit: ${c.changeId.slice(0, 8)} ${c.commitId.slice(0, 8)} ${firstLine(c.description) || '(no description set)'}`,
      'Immutable commits are used to protect shared history.',
      `This operation would rewrite ${bad.length} immutable commits.`,
    ]);
  }

  newCommit(a: NewCommitArgs): Commit {
    const c: Commit = {
      commitId: this.s.ids.commitId(),
      changeId: a.changeId ?? this.s.ids.changeId(),
      parents: [...a.parents],
      description: a.description ?? '',
      tree: a.tree ?? this.s.parentTree(a.parents),
      author: a.author ?? this.s.user,
      timestamp: this.s.clock + 60_000,
      predecessors: a.predecessors ?? [],
    };
    this.s.store.set(c.commitId, c);
    this.view.heads.add(c.commitId);
    this.created.push(c.commitId);
    return c;
  }

  /** Rewrite a commit, keeping its change id. Descendants are rebased in finish(). */
  rewrite(old: Commit, changes: { parents?: readonly string[]; tree?: Tree; description?: string }): Commit {
    const parents = changes.parents ?? old.parents;
    const c = this.newCommit({
      parents,
      tree: changes.tree ?? old.tree,
      description: changes.description ?? old.description,
      changeId: old.changeId,
      author: old.author,
      predecessors: [old.commitId],
    });
    this.rewritten.set(old.commitId, [c.commitId]);
    return c;
  }

  /** Rewrite explicitly requested by the command. */
  rewriteExplicit(old: Commit, changes: { parents?: readonly string[]; tree?: Tree; description?: string }): Commit {
    this.explicit.add(old.commitId);
    const c = this.rewrite(old, changes);
    this.explicit.add(c.commitId);
    return c;
  }

  abandon(id: string, bookmarks: 'delete' | 'parent' = 'delete'): void {
    this.explicit.add(id);
    this.rewritten.set(id, []);
    this.abandonedBookmarkPolicy.set(id, bookmarks);
  }

  /** Map an old commit id to its current replacement(s). */
  resolve(id: string): string[] {
    const r = this.rewritten.get(id);
    if (!r) return [id];
    if (r.length) return r.flatMap((x) => this.resolve(x));
    return this.get(id).parents.flatMap((p) => this.resolve(p));
  }

  /** Latest replacement of `id` (following single rewrites), or null if abandoned. */
  final(id: string): string | null {
    let cur = id;
    for (;;) {
      const r = this.rewritten.get(cur);
      if (!r) return cur;
      if (r.length !== 1) return null;
      cur = r[0];
    }
  }

  /** Rebase all descendants of rewritten commits (idempotent; may be called repeatedly). */
  rebaseDescendants(): void {
    const ids = new Set<string>([...this.s.visible(this.base).map((c) => c.commitId), ...this.created]);
    const order = topoSort(this.s, ids);
    for (const id of order) {
      if (this.refTarget.has(id)) continue;
      const curId = this.final(id);
      if (curId === null) continue;
      const cur = this.get(curId);
      const newParents = dedupe(cur.parents.flatMap((p) => this.resolve(p)));
      if (sameList(newParents, cur.parents)) continue;
      const tree = mergeTrees(this.s.parentTree(cur.parents), this.s.parentTree(newParents), cur.tree);
      this.rewrite(cur, { parents: newParents, tree });
      if (!this.explicit.has(id)) this.rebasedCount++;
    }
  }

  /** Finalize the view: rebase, move refs, fix @, normalize heads. */
  finish(): View {
    this.rebaseDescendants();
    const v = this.view;
    // Bookmarks follow rewrites.
    const viaRef = (id: string): string | null => {
      const t = this.refTarget.get(id);
      return t ? (this.final(t) ?? this.resolve(t)[0]) : null;
    };
    for (const [name, target] of Object.entries(v.bookmarks)) {
      const ref = viaRef(target);
      if (ref) {
        v.bookmarks[name] = ref;
        continue;
      }
      if (!this.rewritten.has(target)) continue;
      const r = this.rewritten.get(target)!;
      if (r.length) v.bookmarks[name] = this.resolve(target)[0];
      else if (this.abandonedBookmarkPolicy.get(target) === 'parent') v.bookmarks[name] = this.resolve(target)[0];
      else delete v.bookmarks[name];
    }
    // Working copy follows rewrites; an abandoned @ gets a fresh empty commit.
    const wcRef = viaRef(v.wc);
    if (wcRef) v.wc = wcRef;
    else if (this.rewritten.has(v.wc)) {
      const r = this.rewritten.get(v.wc)!;
      if (r.length) v.wc = this.resolve(v.wc)[0];
      else {
        const parents = this.resolve(v.wc);
        const fresh = this.newCommit({ parents: parents.length ? parents : [ROOT_COMMIT_ID] });
        v.wc = fresh.commitId;
      }
    }
    // Heads: map old heads through rewrites, add @, then reduce. Refs (bookmarks,
    // remote bookmarks) keep commits visible separately, see Session.visible().
    const candidates = new Set<string>();
    for (const h of v.heads) for (const r of this.resolve(h)) candidates.add(r);
    candidates.add(v.wc);
    const anc = new Set<string>();
    for (const h of candidates) for (const p of this.get(h).parents) for (const a of this.s.ancestors([p])) anc.add(a);
    const heads = [...candidates].filter((h) => !anc.has(h) && h !== ROOT_COMMIT_ID);
    return {
      heads: heads.length ? heads : [ROOT_COMMIT_ID],
      wc: v.wc,
      bookmarks: v.bookmarks,
      remoteBookmarks: v.remoteBookmarks,
      tracked: v.tracked,
    };
  }

}

/** Topological order (parents first) of the given ids, stable by creation. */
export function topoSort(s: Session, ids: Set<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id) || !ids.has(id)) return;
    seen.add(id);
    for (const p of s.get(id).parents) visit(p);
    out.push(id);
  };
  for (const id of s.store.keys()) visit(id);
  return out;
}

export function viewsEqual(a: View, b: View): boolean {
  return (
    a.wc === b.wc &&
    sameList([...a.heads].sort(), [...b.heads].sort()) &&
    JSON.stringify(sortObj(a.bookmarks)) === JSON.stringify(sortObj(b.bookmarks)) &&
    JSON.stringify(sortObj(a.remoteBookmarks)) === JSON.stringify(sortObj(b.remoteBookmarks)) &&
    sameList([...a.tracked].sort(), [...b.tracked].sort())
  );
}

function sortObj(o: Readonly<Record<string, string>>): [string, string][] {
  return Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
}

export function firstLine(s: string): string {
  return s.split('\n')[0];
}

export function dedupe<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

export function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
