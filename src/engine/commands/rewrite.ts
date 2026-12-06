// History rewriting: squash, split, abandon, restore, duplicate, rebase,
// absorb, parallelize, resolve.
import { Formatter, seg } from '../format';
import type { Commit, FileValue, Merge, Tree } from '../model';
import { isMerge } from '../model';
import { JjError, dedupe, topoSort } from '../repo';
import { conflictLabel, conflictedPaths, diffTrees, mergeTrees, pickPaths } from '../tree';
import { missing } from './basic';
import { finishTx, many, message, one, parseArgs, short, type Ctx } from './util';

const REV = { long: 'revision', short: 'r', value: true, aliases: ['revisions'] };
const MSG = { long: 'message', short: 'm', value: true };

function combineDescriptions(dest: string, src: string): string {
  if (!src) return dest;
  if (!dest) return src;
  return `${dest}\n\n${src}`;
}

// ---------------------------------------------------------------------------

export function squash(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(
    argv,
    [
      REV,
      MSG,
      { long: 'from', short: 'f', value: true },
      { long: 'into', short: 't', value: true, aliases: ['to'] },
      { long: 'use-destination-message', short: 'u' },
      { long: 'keep-emptied', short: 'k' },
      { long: 'interactive', short: 'i' },
    ],
    'squash',
  );
  const s = ctx.s;
  if (a.has('revision') && a.has('into')) throw new JjError("the argument '--revision <REVSET>' cannot be used with '--into <REVSET>'");
  let sources: Commit[];
  let dest: Commit;
  if (a.has('revision')) {
    sources = many(ctx, a.all('revision'));
    if (sources.length !== 1) throw new JjError('Cannot squash multiple revisions with -r; use --from');
    if (sources[0].parents.length !== 1) throw new JjError('Cannot squash merge commits without a specified destination', ['Use `--into` to specify which parent to squash into']);
    dest = s.get(sources[0].parents[0]);
  } else {
    sources = many(ctx, a.all('from').length ? a.all('from') : ['@']);
    if (a.has('into')) dest = one(ctx, a.get('into')!);
    else {
      if (sources.length !== 1 || sources[0].parents.length !== 1)
        throw new JjError('Cannot squash merge commits without a specified destination', ['Use `--into` to specify which parent to squash into']);
      dest = s.get(sources[0].parents[0]);
    }
  }
  sources = sources.filter((c) => c.commitId !== dest.commitId);
  if (!sources.length) throw new JjError('Source and destination cannot be the same');
  const tx = s.tx();
  tx.assertMutable([...sources.map((c) => c.commitId), dest.commitId]);
  const paths = a.pos.length ? a.pos : null;
  const moved: { parentTree: Tree; selected: Tree }[] = [];
  let descAcc = '';
  let anyMoved = false;
  for (const src of sources) {
    const pt = s.parentTree(src.parents);
    const changed = diffTrees(pt, src.tree).map((c) => c.path);
    const sel = paths ? changed.filter((p) => paths.some((q) => p === q || p.startsWith(q.replace(/\/?$/, '/')))) : changed;
    if (sel.length) anyMoved = true;
    const selected = pickPaths(pt, src.tree, sel);
    moved.push({ parentTree: pt, selected });
    const remainder = pickPaths(src.tree, pt, sel);
    const allMoved = sel.length === changed.length;
    if (allMoved && !a.has('keep-emptied')) {
      tx.abandon(src.commitId);
      tx.abandonedBookmarkPolicy.set(src.commitId, 'parent');
      descAcc = combineDescriptions(descAcc, src.description);
    } else {
      tx.rewriteExplicit(src, { tree: remainder });
    }
  }
  if (!anyMoved && paths) {
    ctx.out.text('Nothing changed.');
    return;
  }
  // Rebase first (dest may be a descendant), then apply the moved diffs.
  tx.rebaseDescendants();
  const destNowId = tx.final(dest.commitId) ?? dest.commitId;
  const destNow = s.get(destNowId);
  let tree = destNow.tree;
  for (const m of moved) tree = mergeTrees(m.parentTree, tree, m.selected);
  let desc = destNow.description;
  const msg = message(a);
  if (msg !== undefined) desc = msg;
  else if (!a.has('use-destination-message')) desc = combineDescriptions(destNow.description, descAcc);
  const newDest = tx.rewriteExplicit(destNow, { tree, description: desc });
  // Abandoned sources' bookmarks go to the destination.
  for (const [name, t] of Object.entries(tx.view.bookmarks))
    if (sources.some((src) => src.commitId === t && tx.rewritten.get(t)?.length === 0)) tx.view.bookmarks[name] = newDest.commitId;
  finishTx(ctx, tx, `squash commits into ${dest.commitId}`);
  const fromWc = !a.has('revision') && !a.has('from');
  ctx.explain = {
    key: fromWc && !a.has('into') ? 'squash-wc' : 'squash',
    params: { from: sources[0].changeId.slice(0, 8), into: dest.changeId.slice(0, 8) },
  };
}

export function split(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [REV, MSG, { long: 'interactive', short: 'i' }, { long: 'parallel', short: 'p' }], 'split');
  const s = ctx.s;
  const target = one(ctx, a.get('revision') ?? '@');
  const paths = a.pos;
  if (!paths.length)
    throw new JjError('This simulator needs the files to put in the first commit', ['Example: `jj split -m "add a" a.txt`  (selected files go into the first commit)']);
  const tx = s.tx();
  tx.assertMutable([target.commitId]);
  const pt = s.parentTree(target.parents);
  const changed = diffTrees(pt, target.tree).map((c) => c.path);
  const sel = changed.filter((p) => paths.some((q) => p === q || p.startsWith(q.replace(/\/?$/, '/'))));
  if (!sel.length) throw new JjError(`No changes to the given paths in ${target.changeId.slice(0, 8)}`, [`Changed files: ${changed.join(', ') || '(none)'}`]);
  const firstTree = pickPaths(pt, target.tree, sel);
  const first = tx.newCommit({ parents: target.parents, tree: firstTree, description: message(a) ?? '', author: target.author });
  const secondParents = a.has('parallel') ? target.parents : [first.commitId];
  const secondTree = a.has('parallel') ? pickPaths(target.tree, pt, sel) : target.tree;
  const second = tx.rewriteExplicit(target, { parents: secondParents, tree: secondTree });
  if (a.has('parallel')) {
    // Children of the original get both halves as parents.
    for (const ch of s.children(target.commitId)) {
      tx.rewrite(ch, { parents: [...ch.parents.filter((p) => p !== target.commitId), first.commitId, second.commitId] });
    }
  }
  const view = finishTx(ctx, tx, `split commit ${target.commitId}`, { quietWc: false });
  if (view) {
    const f = new Formatter(s, view);
    ctx.out.lines.unshift([seg('Remaining changes: '), ...f.summary(s.get(tx.final(second.commitId) ?? second.commitId))]);
    ctx.out.lines.unshift([seg('Selected changes : '), ...f.summary(s.get(first.commitId))]);
  }
  ctx.explain = { key: 'split', params: { change: target.changeId.slice(0, 8) } };
}

export function abandon(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [REV, { long: 'retain-bookmarks' }, { long: 'restore-descendants' }], 'abandon');
  const s = ctx.s;
  const targets = many(ctx, a.pos.length ? a.pos : a.all('revision').length ? a.all('revision') : ['@']);
  const tx = s.tx();
  tx.assertMutable(targets.map((c) => c.commitId));
  const f = new Formatter(s);
  for (const c of targets) tx.abandon(c.commitId, a.has('retain-bookmarks') ? 'parent' : 'delete');
  const lines = [[seg(`Abandoned ${targets.length} commits:`)], ...targets.map((c) => [seg('  '), ...f.summary(c)])];
  tx.rebaseDescendants();
  const rebased = tx.rebasedCount;
  tx.rebasedCount = 0;
  ctx.out.lines.push(...lines);
  if (rebased) ctx.out.text(`Rebased ${rebased} descendant commits onto parents of abandoned commits.`);
  finishTx(ctx, tx, `abandon commit ${targets[0].commitId}${targets.length > 1 ? ` and ${targets.length - 1} more` : ''}`);
  ctx.explain = { key: 'abandon', params: { change: targets[0].changeId.slice(0, 8), n: targets.length } };
}

export function restore(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(
    argv,
    [
      { long: 'from', short: 'f', value: true },
      { long: 'into', short: 't', value: true, aliases: ['to'] },
      { long: 'changes-in', short: 'c', value: true },
      REV,
    ],
    'restore',
  );
  const s = ctx.s;
  let into: Commit;
  let fromTree: Tree;
  if (a.has('changes-in') || a.has('revision')) {
    into = one(ctx, a.get('changes-in') ?? a.get('revision')!);
    fromTree = s.parentTree(into.parents);
  } else {
    into = one(ctx, a.get('into') ?? '@');
    fromTree = a.has('from') ? one(ctx, a.get('from')!).tree : s.parentTree(into.parents);
  }
  const tx = s.tx();
  tx.assertMutable([into.commitId]);
  const changed = diffTrees(fromTree, into.tree).map((c) => c.path);
  const sel = a.pos.length ? changed.filter((p) => a.pos.includes(p)) : changed;
  if (!sel.length) {
    ctx.out.text('Nothing changed.');
    return;
  }
  const tree = pickPaths(into.tree, fromTree, sel);
  const nc = tx.rewriteExplicit(into, { tree });
  const view = finishTx(ctx, tx, `restore into commit ${into.commitId}`);
  if (view && tx.base.wc !== into.commitId) {
    ctx.out.lines.unshift([seg('Created '), ...new Formatter(s, view).summary(s.get(tx.final(nc.commitId) ?? nc.commitId))]);
  }
  ctx.explain = { key: 'restore', params: { change: into.changeId.slice(0, 8), n: sel.length } };
}

export function duplicate(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(
    argv,
    [
      REV,
      { long: 'onto', short: 'o', value: true, aliases: ['destination', 'd'] },
      { long: 'insert-after', short: 'A', value: true },
      { long: 'insert-before', short: 'B', value: true },
    ],
    'duplicate',
  );
  const s = ctx.s;
  const targets = many(ctx, a.pos.length ? a.pos : a.all('revision').length ? a.all('revision') : ['@']);
  const tx = s.tx();
  const set = new Set(targets.map((c) => c.commitId));
  const copies = new Map<string, string>();
  const dest = a.has('onto') ? many(ctx, a.all('onto')).map((c) => c.commitId) : null;
  for (const id of topoSort(s, set)) {
    const c = s.get(id);
    const inSet = c.parents.filter((p) => set.has(p)).map((p) => copies.get(p)!);
    const parents = inSet.length ? [...inSet, ...c.parents.filter((p) => !set.has(p) && !dest)] : dest ?? c.parents;
    const tree = mergeTrees(s.parentTree(c.parents), s.parentTree(parents), c.tree);
    const copy = tx.newCommit({ parents, tree, description: c.description, author: c.author });
    copies.set(id, copy.commitId);
  }
  const view = finishTx(ctx, tx, `duplicate ${targets.length} commit(s)`);
  if (view) {
    const f = new Formatter(s, view);
    for (const [orig, copy] of copies) ctx.out.push(seg(`Duplicated ${orig.slice(0, 12)} as `), ...f.summary(s.get(copy)));
  }
  ctx.explain = { key: 'duplicate', params: { n: targets.length } };
}

// ---------------------------------------------------------------------------
// rebase
// ---------------------------------------------------------------------------

export function rebase(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(
    argv,
    [
      { long: 'revisions', short: 'r', value: true, aliases: ['revision'] },
      { long: 'source', short: 's', value: true },
      { long: 'branch', short: 'b', value: true },
      { long: 'onto', short: 'o', value: true, aliases: ['destination', 'd'] },
      { long: 'insert-after', short: 'A', value: true, aliases: ['after'] },
      { long: 'insert-before', short: 'B', value: true, aliases: ['before'] },
      { long: 'skip-emptied' },
    ],
    'rebase',
  );
  const s = ctx.s;
  const onto = a.all('onto');
  const after = a.all('insert-after');
  const before = a.all('insert-before');
  if (!onto.length && !after.length && !before.length)
    throw new JjError('the following required arguments were not provided:\n  <--onto <REVSETS>|--insert-after <REVSETS>|--insert-before <REVSETS>>', [
      'Example: `jj rebase -r @ -o main`',
    ]);
  const tx = s.tx();
  // Which commits move?
  let mode: 'r' | 's' | 'b' = 'b';
  let roots: Commit[];
  if (a.has('revisions')) {
    mode = 'r';
    roots = many(ctx, a.all('revisions'));
  } else if (a.has('source')) {
    mode = 's';
    roots = many(ctx, a.all('source'));
  } else {
    const branch = many(ctx, a.all('branch').length ? a.all('branch') : ['@']);
    const destIds = many(ctx, [...onto, ...after, ...before]).map((c) => c.commitId);
    const destAnc = s.ancestors(destIds);
    const set = new Set([...s.ancestors(branch.map((c) => c.commitId))].filter((id) => !destAnc.has(id)));
    roots = [...set].filter((id) => !s.get(id).parents.some((p) => set.has(p))).map((id) => s.get(id));
    mode = 's';
    if (!roots.length) {
      ctx.out.text('Nothing changed.');
      return;
    }
  }
  // The full set of commits that move with the operation.
  const moving = mode === 'r' ? new Set(roots.map((c) => c.commitId)) : s.descendants(roots.map((c) => c.commitId));
  tx.assertMutable(moving);
  const destCommits = many(ctx, onto.length ? onto : after.length ? after : before);
  for (const d of destCommits) {
    if (moving.has(d.commitId)) {
      const which = mode === 'r' ? 'itself' : 'a descendant';
      throw new JjError(`Cannot rebase ${d.commitId.slice(0, 12)} onto ${which}`);
    }
  }
  // Children-to-reattach for -A / -B.
  let reattach: Commit[] = [];
  let destParents: string[];
  if (before.length) {
    reattach = destCommits;
    destParents = dedupe(destCommits.flatMap((c) => c.parents));
    tx.assertMutable(reattach.map((c) => c.commitId));
  } else if (after.length) {
    const ds = new Set(destCommits.map((c) => c.commitId));
    reattach = s.visible().filter((c) => c.parents.some((p) => ds.has(p)) && !moving.has(c.commitId));
    destParents = destCommits.map((c) => c.commitId);
    tx.assertMutable(reattach.map((c) => c.commitId));
  } else destParents = destCommits.map((c) => c.commitId);

  const order = topoSort(s, moving);
  if (mode === 's') {
    for (const id of order) {
      const c = s.get(id);
      if (roots.some((r) => r.commitId === id)) {
        const tree = mergeTrees(s.parentTree(c.parents), s.parentTree(destParents), c.tree);
        tx.rewriteExplicit(c, { parents: destParents, tree });
      }
    }
  } else {
    // -r: lift the commits out, reparent children onto the old parents, then place copies.
    for (const id of order) tx.abandon(id, 'parent');
    tx.rebaseDescendants();
    const resolvedDest = dedupe(destParents.flatMap((d) => tx.resolve(d)));
    for (const id of order) {
      const c = s.get(id);
      const inSet = c.parents.filter((p) => moving.has(p)).map((p) => tx.final(tx.refTarget.get(p)!)!);
      const parents = inSet.length ? inSet : resolvedDest;
      const tree = mergeTrees(s.parentTree(c.parents), s.parentTree(parents), c.tree);
      const copy = tx.newCommit({ parents, tree, description: c.description, changeId: c.changeId, author: c.author, predecessors: [c.commitId] });
      tx.refTarget.set(id, copy.commitId);
      tx.explicit.add(copy.commitId);
    }
  }
  // Reattach children for -A/-B onto the heads of the moved set.
  if (reattach.length) {
    tx.rebaseDescendants();
    const movedNow = [...moving].map((id) => (mode === 'r' ? tx.final(tx.refTarget.get(id)!) : tx.final(id))).filter((x): x is string => !!x);
    const movedSet = new Set(movedNow);
    const heads = movedNow.filter((id) => !movedNow.some((o) => o !== id && s.get(o).parents.includes(id)));
    for (const ch of reattach) {
      const cur = s.get(tx.final(ch.commitId) ?? ch.commitId);
      const keep = cur.parents.filter((p) => !destParents.includes(p) && !movedSet.has(p));
      const parents = [...keep, ...heads];
      const tree = mergeTrees(s.parentTree(cur.parents), s.parentTree(parents), cur.tree);
      tx.rewrite(cur, { parents, tree });
    }
  }
  const n = moving.size;
  ctx.out.text(`Rebased ${n} commits to destination`);
  finishTx(ctx, tx, `rebase ${n} commits`);
  ctx.explain = { key: `rebase-${mode === 'r' ? 'r' : a.has('source') ? 's' : 'b'}${after.length ? '-A' : before.length ? '-B' : ''}`, params: { n } };
}

// ---------------------------------------------------------------------------

export function absorb(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [{ long: 'from', short: 'f', value: true }, { long: 'into', short: 't', value: true }], 'absorb');
  const s = ctx.s;
  const src = one(ctx, a.get('from') ?? '@');
  const pt = s.parentTree(src.parents);
  const changes = diffTrees(pt, src.tree).filter((c) => !a.pos.length || a.pos.includes(c.path));
  const imm = s.immutableSet();
  const tx = s.tx();
  tx.assertMutable([src.commitId]);
  const moves = new Map<string, string[]>(); // dest id -> paths
  const kept: string[] = [];
  for (const ch of changes) {
    // Walk ancestors (first-parent) to find the nearest mutable commit touching this file.
    let cur = src.parents[0];
    let found: string | null = null;
    while (cur && !imm.has(cur)) {
      const c = s.get(cur);
      if (diffTrees(s.parentTree(c.parents), c.tree).some((d) => d.path === ch.path)) {
        found = cur;
        break;
      }
      cur = c.parents[0];
    }
    if (found) moves.set(found, [...(moves.get(found) ?? []), ch.path]);
    else kept.push(ch.path);
  }
  if (!moves.size) {
    ctx.out.text('Nothing to absorb.');
    return;
  }
  // Move each file's diff into its destination, nearest first.
  let remainder = src.tree;
  for (const paths of moves.values()) remainder = pickPaths(remainder, pt, paths);
  tx.rewriteExplicit(src, { tree: remainder });
  for (const [destId, paths] of moves) {
    const cur = s.get(tx.final(destId) ?? destId);
    const selected = pickPaths(pt, src.tree, paths);
    tx.rewriteExplicit(cur, { tree: mergeTrees(pt, cur.tree, selected) });
  }
  const f = new Formatter(s);
  ctx.out.text(`Absorbed changes into ${moves.size} revisions:`);
  for (const destId of moves.keys()) ctx.out.push(seg('  '), ...f.summary(s.get(destId)));
  if (kept.length) ctx.out.text(`Remaining changes: ${kept.join(', ')}`);
  finishTx(ctx, tx, `absorb changes into ${moves.size} commits`);
  ctx.explain = { key: 'absorb', params: { n: moves.size } };
}

export function parallelize(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [], 'parallelize');
  const s = ctx.s;
  if (!a.pos.length) missing('parallelize', '<REVSETS>...');
  const targets = many(ctx, a.pos);
  const set = new Set(targets.map((c) => c.commitId));
  if (set.size < 2) {
    ctx.out.text('Nothing changed.');
    return;
  }
  const tx = s.tx();
  tx.assertMutable(set);
  const roots = targets.filter((c) => !c.parents.some((p) => set.has(p)));
  const rootParents = dedupe(roots.flatMap((c) => c.parents));
  const order = topoSort(s, set);
  const outsideChildren = s.visible().filter((c) => !set.has(c.commitId) && c.parents.some((p) => set.has(p)));
  tx.assertMutable(outsideChildren.map((c) => c.commitId));
  const copies: string[] = [];
  for (const id of order) {
    const c = s.get(id);
    const parents = dedupe([...rootParents, ...c.parents.filter((p) => !set.has(p) && !rootParents.includes(p))]);
    const tree = mergeTrees(s.parentTree(c.parents), s.parentTree(parents), c.tree);
    const nc = tx.rewriteExplicit(c, { parents, tree });
    copies.push(nc.commitId);
  }
  for (const ch of outsideChildren) {
    const parents = dedupe([...ch.parents.filter((p) => !set.has(p)), ...copies]);
    tx.rewrite(ch, { parents, tree: ch.tree });
  }
  finishTx(ctx, tx, `parallelize ${set.size} commits`);
  ctx.explain = { key: 'parallelize', params: { n: set.size } };
}

export function resolve(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [REV, { long: 'list', short: 'l' }, { long: 'tool', value: true }], 'resolve');
  const s = ctx.s;
  const target = one(ctx, a.get('revision') ?? '@');
  const paths = conflictedPaths(target.tree).filter((p) => !a.pos.length || a.pos.includes(p));
  if (a.has('list')) {
    if (!paths.length) throw new JjError(`No conflicts found at this revision`);
    for (const p of paths) ctx.out.push(seg(p.padEnd(8) + ' '), seg(conflictLabel(target.tree[p] as Merge), 'conflict'));
    ctx.explain = { key: 'resolve-list' };
    return;
  }
  if (!paths.length) throw new JjError('No conflicts found at this revision');
  const tool = a.get('tool');
  if (tool !== ':ours' && tool !== ':theirs')
    throw new JjError('This simulator has no merge tool', [
      'Edit the file to remove the conflict markers (e.g. `echo "fixed" > file.txt`),',
      'or pick a side with `jj resolve --tool :ours` / `jj resolve --tool :theirs`.',
    ]);
  const tx = s.tx();
  tx.assertMutable([target.commitId]);
  const tree: Record<string, FileValue> = { ...target.tree };
  for (const p of paths) {
    const m = tree[p];
    if (!isMerge(m)) continue;
    const pick = tool === ':ours' ? m.adds[0] : m.adds[m.adds.length - 1];
    if (pick === null) delete tree[p];
    else tree[p] = pick;
  }
  tx.rewriteExplicit(target, { tree });
  ctx.out.text(`Resolving conflicts in: ${paths.join(', ')}`);
  finishTx(ctx, tx, `Resolve conflicts in commit ${target.commitId}`);
  ctx.explain = { key: 'resolve', params: { n: paths.length } };
}

export { short };
