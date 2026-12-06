// Inspecting and creating commits: status, log, show, diff, describe, new,
// commit, edit, next, prev.
import { Formatter, fmtTime, seg, type Line } from '../format';
import { ROOT_COMMIT_ID } from '../ids';
import type { Commit, Tree } from '../model';
import { JjError, firstLine } from '../repo';
import { evalRevset } from '../revset';
import { diffLines, diffTrees, fileText, pickPaths, splitLines } from '../tree';
import { finishTx, many, message, one, parseArgs, printWcConflicts, short, type Ctx } from './util';

const REV = { long: 'revision', short: 'r', value: true, aliases: ['revisions'] };
const MSG = { long: 'message', short: 'm', value: true };

export const DEFAULT_LOG_REVSET = '@ | ancestors(immutable_heads().., 2) | trunk()';

// ---------------------------------------------------------------------------

export function status(ctx: Ctx, argv: string[]): void {
  parseArgs(argv, [], 'status');
  const s = ctx.s;
  const f = new Formatter(s);
  const wc = s.get(s.view.wc);
  const changes = diffTrees(s.parentTree(wc.parents), wc.tree);
  if (!changes.length) ctx.out.text('The working copy has no changes.');
  else {
    ctx.out.text('Working copy changes:');
    for (const ch of changes) ctx.out.push(seg(ch.status === 'C' ? 'C' : ch.status, `st-${ch.status}`), seg(' ' + ch.path));
  }
  ctx.out.push(seg('Working copy  (@) : '), ...f.summary(wc));
  for (const p of wc.parents) ctx.out.push(seg('Parent commit (@-): '), ...f.summary(s.get(p)));
  printWcConflicts(ctx, s.view);
  ctx.explain = { key: 'status' };
}

export function log(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [REV, { long: 'limit', short: 'n', value: true }, { long: 'no-graph', short: 'G' }], 'log');
  const s = ctx.s;
  const revs = a.all('revision');
  const ids = new Set<string>();
  for (const r of revs.length ? revs : [DEFAULT_LOG_REVSET]) for (const id of evalRevset(s, r)) ids.add(id);
  let lines = new Formatter(s).log(ids);
  const limit = a.get('limit');
  if (limit) {
    // Each commit is ~2 lines; cut by commit count.
    let count = 0;
    const out: Line[] = [];
    for (const l of lines) {
      if (/[@○◆×]/.test(l.map((x) => x.t).join('').slice(0, 12)) && l.some((x) => x.c === 'change-prefix')) count++;
      if (count > Number(limit)) break;
      out.push(l);
    }
    lines = out;
  }
  ctx.out.lines.push(...lines);
  ctx.explain = { key: revs.length ? 'log-revset' : 'log' };
}

// ---------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------

export function renderDiff(from: Tree, to: Tree, paths: string[] | null, git: boolean): Line[] {
  const out: Line[] = [];
  for (const ch of diffTrees(from, to)) {
    if (paths && !paths.some((p) => ch.path === p || ch.path.startsWith(p.replace(/\/?$/, '/')))) continue;
    const before = splitLines(fileText(ch.before) ?? '');
    const after = splitLines(fileText(ch.after) ?? '');
    if (git) {
      out.push([seg(`diff --git a/${ch.path} b/${ch.path}`, 'diff-header')]);
      if (ch.status === 'A') out.push([seg('new file mode 100644', 'diff-header')]);
      if (ch.status === 'D') out.push([seg('deleted file mode 100644', 'diff-header')]);
      out.push([seg(ch.status === 'A' ? '--- /dev/null' : `--- a/${ch.path}`, 'diff-header')]);
      out.push([seg(ch.status === 'D' ? '+++ /dev/null' : `+++ b/${ch.path}`, 'diff-header')]);
      out.push([seg(`@@ -1,${before.length} +1,${after.length} @@`, 'diff-hunk')]);
      for (const d of diffLines(before, after))
        out.push([seg((d.op === 'eq' ? ' ' : d.op === 'del' ? '-' : '+') + d.line, d.op === 'eq' ? undefined : d.op === 'del' ? 'diff-del' : 'diff-add')]);
      continue;
    }
    const label =
      ch.status === 'A' ? 'Added regular file' : ch.status === 'D' ? 'Removed regular file' : ch.status === 'C' ? 'Resolved conflict in' : 'Modified regular file';
    const isConflictNow = typeof ch.after === 'object';
    out.push([seg(`${isConflictNow ? 'Created conflict in' : label} ${ch.path}:`, 'diff-header')]);
    const ops = diffLines(before, after);
    // Show changed lines with up to 3 lines of context.
    const keep = ops.map(() => false);
    ops.forEach((o, i) => {
      if (o.op !== 'eq') for (let k = Math.max(0, i - 3); k <= Math.min(ops.length - 1, i + 3); k++) keep[k] = true;
    });
    let skipped = false;
    ops.forEach((o, i) => {
      if (!keep[i]) {
        if (!skipped) out.push([seg('    ...', 'dim')]);
        skipped = true;
        return;
      }
      skipped = false;
      const l = o.a !== undefined ? String(o.a + 1).padStart(4) : '    ';
      const r = o.b !== undefined ? String(o.b + 1).padStart(5) : '     ';
      if (o.op === 'eq') out.push([seg(`${l}${r}: `, 'dim'), seg(o.line)]);
      else if (o.op === 'del') out.push([seg(`${l}${r}: `, 'diff-del'), seg(o.line, 'diff-del')]);
      else out.push([seg(`${l}${r}: `, 'diff-add'), seg(o.line, 'diff-add')]);
    });
  }
  return out;
}

export function diff(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(
    argv,
    [REV, { long: 'from', short: 'f', value: true }, { long: 'to', short: 't', value: true }, { long: 'git' }, { long: 'summary', short: 's' }, { long: 'stat' }],
    'diff',
  );
  const s = ctx.s;
  let from: Tree;
  let to: Tree;
  if (a.has('from') || a.has('to')) {
    from = one(ctx, a.get('from') ?? '@').tree;
    to = one(ctx, a.get('to') ?? '@').tree;
  } else {
    const c = one(ctx, a.get('revision') ?? '@');
    from = s.parentTree(c.parents);
    to = c.tree;
  }
  const paths = a.pos.length ? a.pos : null;
  if (a.has('summary') || a.has('stat')) {
    for (const ch of diffTrees(from, to)) if (!paths || paths.includes(ch.path)) ctx.out.push(seg(ch.status, `st-${ch.status}`), seg(' ' + ch.path));
  } else ctx.out.lines.push(...renderDiff(from, to, paths, a.has('git')));
  ctx.explain = { key: 'diff' };
}

export function show(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [REV, { long: 'git' }, { long: 'summary', short: 's' }], 'show');
  const s = ctx.s;
  const c = one(ctx, a.pos[0] ?? a.get('revision') ?? '@');
  const bms = s.bookmarkLabels(c.commitId);
  ctx.out.push(seg('Commit ID: '), seg(c.commitId, 'commit-prefix'));
  ctx.out.push(seg('Change ID: '), seg(c.changeId, 'change-prefix'));
  if (bms.length) ctx.out.push(seg('Bookmarks: '), seg(bms.join(' '), 'bookmark'));
  if (c.commitId !== ROOT_COMMIT_ID) {
    const name = c.author.split('@')[0];
    ctx.out.push(seg(`Author   : ${name} <${c.author}> (${fmtTime(c.timestamp)})`));
    ctx.out.push(seg(`Committer: ${name} <${c.author}> (${fmtTime(c.timestamp)})`));
  }
  ctx.out.text('');
  if (c.description) for (const l of c.description.split('\n')) ctx.out.push(seg('    ' + l));
  else ctx.out.push(seg('    (no description set)', 'desc-none'));
  ctx.out.text('');
  ctx.out.lines.push(...renderDiff(s.parentTree(c.parents), c.tree, null, a.has('git')));
  ctx.explain = { key: 'show' };
}

// ---------------------------------------------------------------------------
// Creating & describing
// ---------------------------------------------------------------------------

export function describe(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [REV, MSG, { long: 'stdin' }, { long: 'no-edit' }], 'describe');
  const msg = message(a);
  const targets = many(ctx, a.pos.length ? a.pos : a.all('revision').length ? a.all('revision') : ['@']);
  if (msg === undefined) {
    throw new JjError('This simulator has no text editor', ['Pass the description with -m, e.g. `jj describe -m "add feature"`']);
  }
  const tx = ctx.s.tx();
  tx.assertMutable(targets.map((c) => c.commitId));
  for (const c of targets) if (c.description !== msg) tx.rewriteExplicit(c, { description: msg });
  if (!tx.rewritten.size) {
    ctx.out.text('Nothing changed.');
    return;
  }
  finishTx(ctx, tx, `describe commit ${targets[0].commitId}`);
  ctx.explain = { key: 'describe', params: { change: targets[0].changeId.slice(0, 8) } };
}

export function newCmd(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(
    argv,
    [
      MSG,
      { long: 'insert-after', short: 'A', value: true, aliases: ['after'] },
      { long: 'insert-before', short: 'B', value: true, aliases: ['before'] },
      { long: 'no-edit' },
      REV,
    ],
    'new',
  );
  const s = ctx.s;
  const tx = s.tx();
  const msg = message(a) ?? '';
  const after = a.all('insert-after');
  const before = a.all('insert-before');
  let created: Commit;
  if (after.length || before.length) {
    // Insert into the middle of the graph.
    const afterC = many(ctx, after);
    const beforeC = many(ctx, before);
    tx.assertMutable(beforeC.map((c) => c.commitId));
    const parents = afterC.length ? afterC.map((c) => c.commitId) : [...new Set(beforeC.flatMap((c) => c.parents))];
    let children = beforeC;
    if (!beforeC.length) {
      const set = new Set(parents);
      children = s.visible().filter((c) => c.parents.some((p) => set.has(p)));
    }
    tx.assertMutable(children.map((c) => c.commitId));
    created = tx.newCommit({ parents, description: msg });
    for (const ch of children) {
      if (ch.commitId === created.commitId) continue;
      const np = [...ch.parents.filter((p) => !parents.includes(p)), created.commitId];
      tx.rewrite(ch, { parents: np, tree: ch.tree });
      // Content stays identical: the new commit is empty, so trees are unchanged.
      tx.rebasedCount++;
    }
  } else {
    const parents = many(ctx, a.pos.length ? a.pos : a.all('revision').length ? a.all('revision') : ['@']);
    created = tx.newCommit({ parents: parents.map((c) => c.commitId), description: msg });
  }
  if (!a.has('no-edit')) tx.view.wc = created.commitId;
  finishTx(ctx, tx, 'new empty commit');
  ctx.explain = { key: after.length || before.length ? 'new-insert' : created.parents.length > 1 ? 'new-merge' : 'new' };
}

export function commit(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [MSG, { long: 'interactive', short: 'i' }], 'commit');
  const msg = message(a);
  const s = ctx.s;
  if (msg === undefined) throw new JjError('This simulator has no text editor', ['Pass the description with -m, e.g. `jj commit -m "add feature"`']);
  const wc = s.get(s.view.wc);
  const tx = s.tx();
  tx.assertMutable([wc.commitId]);
  let committedTree = wc.tree;
  if (a.pos.length) committedTree = pickPaths(s.parentTree(wc.parents), wc.tree, a.pos);
  const done = tx.rewriteExplicit(wc, { description: msg, tree: committedTree });
  const next = tx.newCommit({ parents: [done.commitId], tree: wc.tree });
  tx.refTarget.set(wc.commitId, done.commitId);
  // @ moves to the new commit; bookmarks stay on the committed one.
  tx.view.wc = next.commitId;
  finishTx(ctx, tx, `commit ${wc.commitId}`);
  ctx.explain = { key: 'commit', params: { change: done.changeId.slice(0, 8) } };
}

export function edit(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [REV], 'edit');
  const target = one(ctx, a.pos[0] ?? a.get('revision') ?? missing('edit', '<REVSET>'));
  const s = ctx.s;
  if (target.commitId === s.view.wc) {
    ctx.out.text('Already editing that commit');
    return;
  }
  const tx = s.tx();
  tx.assertMutable([target.commitId]);
  tx.view.wc = target.commitId;
  tx.view.heads.add(target.commitId);
  finishTx(ctx, tx, `edit commit ${target.commitId}`);
  ctx.explain = { key: 'edit', params: { change: target.changeId.slice(0, 8) } };
}

export function missing(cmd: string, what: string): never {
  throw new JjError(`the following required arguments were not provided:\n  ${what}`, [`Usage: jj ${cmd} ${what}`]);
}

function step(ctx: Ctx, argv: string[], dir: 'next' | 'prev'): void {
  const a = parseArgs(argv, [{ long: 'edit', short: 'e' }, { long: 'no-edit', short: 'n' }, { long: 'conflict' }], dir);
  const s = ctx.s;
  const n = Number(a.pos[0] ?? 1);
  const wc = s.get(s.view.wc);
  const editMode = a.has('edit');
  // In non-edit mode we move relative to @'s parent.
  let start: Commit[] = editMode ? [wc] : wc.parents.map((p) => s.get(p));
  for (let i = 0; i < n; i++) {
    const next: Commit[] =
      dir === 'prev'
        ? start.flatMap((c) => c.parents.map((p) => s.get(p)))
        : start.flatMap((c) => s.children(c.commitId).filter((x) => x.commitId !== wc.commitId));
    if (!next.length) throw new JjError(dir === 'prev' ? 'No ancestor found ' + n + ' commit(s) back' : `No descendant found ${n} commit(s) forward`);
    if (next.length > 1)
      throw new JjError(`ambiguous ${dir} commit, choose one to target:`, next.map((c) => `${c.changeId.slice(0, 8)} ${firstLine(c.description) || '(no description set)'}`));
    start = next;
  }
  const target = start[0];
  const tx = s.tx();
  if (editMode) {
    tx.assertMutable([target.commitId]);
    tx.view.wc = target.commitId;
  } else {
    const c = tx.newCommit({ parents: [target.commitId] });
    tx.view.wc = c.commitId;
  }
  finishTx(ctx, tx, `${dir}: ${wc.changeId.slice(0, 12)} -> ${editMode ? 'editing' : 'new commit on'} ${target.changeId.slice(0, 12)}`);
  ctx.explain = { key: dir, params: { change: target.changeId.slice(0, 8) } };
}

export const next = (ctx: Ctx, argv: string[]) => step(ctx, argv, 'next');
export const prev = (ctx: Ctx, argv: string[]) => step(ctx, argv, 'prev');

export { short };
