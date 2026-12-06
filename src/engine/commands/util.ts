// Shared helpers for command implementations.
import { Formatter, Out, seg } from '../format';
import { ROOT_COMMIT_ID } from '../ids';
import type { Commit, View } from '../model';
import { JjError, viewsEqual, type Session, type Tx } from '../repo';
import { resolveMany, resolveSingle } from '../revset';
import { conflictLabel, conflictedPaths, fileText } from '../tree';
import { isMerge } from '../model';

export interface Explain {
  key: string;
  params?: Record<string, string | number>;
}

export interface Ctx {
  s: Session;
  out: Out;
  argv: string[];
  /** Raw command line, for the op log. */
  line: string;
  explain?: Explain;
  /** UI hint: open an editor modal for this file (shell `edit`). */
  openEditor?: string;
}

export type Command = (ctx: Ctx, args: Parsed) => void;

// ---------------------------------------------------------------------------
// Argument parsing (clap-like subset)
// ---------------------------------------------------------------------------

export interface FlagSpec {
  long: string;
  short?: string;
  value?: boolean;
  aliases?: string[];
}

export interface Parsed {
  flags: Map<string, string[]>;
  pos: string[];
  has(name: string): boolean;
  get(name: string): string | undefined;
  all(name: string): string[];
}

export function parseArgs(argv: string[], specs: FlagSpec[], cmd: string): Parsed {
  const flags = new Map<string, string[]>();
  const pos: string[] = [];
  const byLong = new Map<string, FlagSpec>();
  const byShort = new Map<string, FlagSpec>();
  for (const sp of specs) {
    byLong.set(sp.long, sp);
    for (const a of sp.aliases ?? []) byLong.set(a, sp);
    if (sp.short) byShort.set(sp.short, sp);
  }
  const add = (sp: FlagSpec, v: string) => flags.set(sp.long, [...(flags.get(sp.long) ?? []), v]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--') && a.length > 2) {
      const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
      const sp = byLong.get(name);
      if (!sp) throw unexpectedArg(a, cmd);
      if (sp.value) {
        const v = inline ?? argv[++i];
        if (v === undefined) throw new JjError(`a value is required for '--${sp.long}' but none was supplied`);
        add(sp, v);
      } else add(sp, 'true');
      continue;
    }
    if (a.startsWith('-') && a.length > 1 && !/^-\d/.test(a)) {
      const sp = byShort.get(a[1]);
      if (!sp) throw unexpectedArg(a, cmd);
      if (sp.value) {
        const v = a.length > 2 ? a.slice(2).replace(/^=/, '') : argv[++i];
        if (v === undefined) throw new JjError(`a value is required for '-${sp.short}' but none was supplied`);
        add(sp, v);
      } else {
        add(sp, 'true');
        // Bundled boolean shorts like -ab
        for (const ch of a.slice(2)) {
          const sp2 = byShort.get(ch);
          if (!sp2 || sp2.value) throw unexpectedArg(a, cmd);
          add(sp2, 'true');
        }
      }
      continue;
    }
    pos.push(a);
  }
  return {
    flags,
    pos,
    has: (n) => flags.has(n),
    get: (n) => flags.get(n)?.at(-1),
    all: (n) => flags.get(n) ?? [],
  };
}

function unexpectedArg(a: string, cmd: string): JjError {
  return new JjError(`unexpected argument '${a}' found`, [`Run \`jj ${cmd} --help\` to see the supported options.`]);
}

// ---------------------------------------------------------------------------
// Revision helpers
// ---------------------------------------------------------------------------

export function one(ctx: Ctx, revset: string): Commit {
  return ctx.s.get(resolveSingle(ctx.s, revset));
}

export function many(ctx: Ctx, revsets: string[]): Commit[] {
  const ids: string[] = [];
  for (const r of revsets) for (const id of resolveMany(ctx.s, r)) if (!ids.includes(id)) ids.push(id);
  return ids.map((id) => ctx.s.get(id));
}

export function message(args: Parsed): string | undefined {
  const ms = args.all('message');
  return ms.length ? ms.join('\n\n') : undefined;
}

export function short(c: Commit): string {
  return c.commitId.slice(0, 12);
}

// ---------------------------------------------------------------------------
// Snapshot of pending working-copy edits
// ---------------------------------------------------------------------------

export function snapshot(s: Session, line: string): boolean {
  if (!s.workdir) return false;
  const wc = s.get(s.view.wc);
  const tree: Record<string, import('../model').FileValue> = {};
  for (const [p, text] of Object.entries(s.workdir)) {
    const old = wc.tree[p];
    if (isMerge(old) && (text === fileText(old) || /^<{7}( |$)/m.test(text))) tree[p] = old;
    else tree[p] = text;
  }
  s.workdir = null;
  const same =
    Object.keys(tree).length === Object.keys(wc.tree).length &&
    Object.keys(tree).every((k) => JSON.stringify(tree[k]) === JSON.stringify(wc.tree[k]));
  if (same) return false;
  const tx = s.tx();
  tx.rewriteExplicit(wc, { tree });
  const view = tx.finish();
  s.recordOp(view, 'snapshot working copy', line, 'normal', tx.created);
  return true;
}

/** Files as they would appear on disk for the working-copy commit. */
export function workingFiles(s: Session): Record<string, string> {
  if (s.workdir) return s.workdir;
  const out: Record<string, string> = {};
  for (const [p, v] of Object.entries(s.get(s.view.wc).tree)) out[p] = fileText(v) ?? '';
  return out;
}

// ---------------------------------------------------------------------------
// Finishing a transaction
// ---------------------------------------------------------------------------

/** Abandon the old @ if it's discardable and nothing builds on it. */
export function discardOldWc(tx: Tx, oldWc: string): void {
  const s = tx.s;
  if (tx.view.wc === oldWc || tx.rewritten.has(oldWc) || oldWc === ROOT_COMMIT_ID) return;
  const c = s.get(oldWc);
  if (c.description || !s.isEmpty(c)) return;
  if (Object.values(tx.view.bookmarks).includes(oldWc)) return;
  const hasChild =
    s.visible(tx.base).some((x) => x.parents.includes(oldWc) && tx.final(x.commitId) !== null) ||
    tx.created.some((id) => s.get(id).parents.includes(oldWc));
  if (hasChild) return;
  tx.abandon(oldWc);
}

export interface FinishOpts {
  /** Print "Rebased N descendant commits." (default true). */
  reportRebased?: boolean;
  quietWc?: boolean;
}

export function finishTx(ctx: Ctx, tx: Tx, opDesc: string, opts: FinishOpts = {}): View | null {
  const s = ctx.s;
  const before = tx.base;
  discardOldWc(tx, before.wc);
  const view = tx.finish();
  if (viewsEqual(view, before)) {
    ctx.out.text('Nothing changed.');
    return null;
  }
  const beforeConflicts = new Set(s.visible(before).filter((c) => s.isConflicted(c)).map((c) => c.changeId));
  s.recordOp(view, opDesc, ctx.line, 'normal', tx.created);
  if ((opts.reportRebased ?? true) && tx.rebasedCount > 0) ctx.out.text(`Rebased ${tx.rebasedCount} descendant commits.`);
  reportWcChange(ctx, before, view, opts.quietWc);
  // New conflicts
  // Only report commits where a conflict originates (not ones inheriting it from a parent).
  const newlyConflicted = s
    .visible(view)
    .filter((c) => s.isConflicted(c) && !beforeConflicts.has(c.changeId) && !c.parents.some((p) => s.isConflicted(s.get(p))));
  if (newlyConflicted.length) reportNewConflicts(ctx, view, newlyConflicted);
  return view;
}

export function reportWcChange(ctx: Ctx, before: View, after: View, quiet = false): void {
  const s = ctx.s;
  if (before.wc === after.wc) return;
  const f = new Formatter(s, after);
  const wc = s.get(after.wc);
  if (!quiet) {
    ctx.out.push(seg('Working copy  (@) now at: '), ...f.summary(wc));
    for (const p of wc.parents) ctx.out.push(seg('Parent commit (@-)      : '), ...f.summary(s.get(p)));
  }
  // File checkout stats
  const a = s.get(before.wc).tree;
  const b = wc.tree;
  let added = 0;
  let modified = 0;
  let removed = 0;
  for (const p of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[p] === undefined) added++;
    else if (b[p] === undefined) removed++;
    else if (JSON.stringify(a[p]) !== JSON.stringify(b[p])) modified++;
  }
  if (added || modified || removed) ctx.out.text(`Added ${added} files, modified ${modified} files, removed ${removed} files`);
  printWcConflicts(ctx, after);
}

export function printWcConflicts(ctx: Ctx, view: View): void {
  const s = ctx.s;
  const wc = s.get(view.wc);
  const paths = conflictedPaths(wc.tree);
  if (!paths.length) return;
  ctx.out.warn('There are unresolved conflicts at these paths:');
  for (const p of paths) ctx.out.push(seg(p.padEnd(8) + ' '), seg(conflictLabel(wc.tree[p] as import('../model').Merge), 'conflict'));
}

function reportNewConflicts(ctx: Ctx, view: View, commits: Commit[]): void {
  const f = new Formatter(ctx.s, view);
  ctx.out.text(`New conflicts appeared in ${commits.length} commits:`);
  for (const c of commits) ctx.out.push(seg('  '), ...f.summary(c));
  const first = commits[0];
  ctx.out.hint(
    'To resolve the conflicts, start by creating a commit on top of\nthe conflicted commit:\n' +
      `  jj new ${first.changeId.slice(0, 8)}\n` +
      'Then use `jj resolve`, or edit the conflict markers in the file directly.\n' +
      'Once the conflicts are resolved, you can inspect the result with `jj diff`.\n' +
      'Then run `jj squash` to move the resolution into the conflicted commit.',
  );
}
