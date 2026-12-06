// Bookmarks and the simulated `origin` remote.
import { Formatter, seg } from '../format';
import type { Commit, View } from '../model';
import { JjError, firstLine, viewsEqual, type Session } from '../repo';
import { evalRevset } from '../revset';
import { missing } from './basic';
import { finishTx, one, parseArgs, reportWcChange, type Ctx } from './util';

const REV = { long: 'revision', short: 'r', value: true, aliases: ['to'] };

function isAncestor(s: Session, a: string, b: string): boolean {
  return s.ancestors([b]).has(a);
}

function validName(name: string): void {
  if (!/^[A-Za-z0-9._/-]+$/.test(name) || name.includes('@'))
    throw new JjError(`Failed to parse bookmark name: \`${name}\``, ['Bookmark names may contain letters, digits, `-`, `_`, `.` and `/`.']);
}

export function bookmark(ctx: Ctx, argv: string[]): void {
  const [sub, ...rest] = argv;
  const s = ctx.s;
  switch (sub) {
    case 'create':
    case 'c': {
      const a = parseArgs(rest, [REV], 'bookmark create');
      if (!a.pos.length) missing('bookmark create', '<NAMES>...');
      const target = one(ctx, a.get('revision') ?? '@');
      const tx = s.tx();
      for (const n of a.pos) {
        validName(n);
        if (n in tx.view.bookmarks) throw new JjError(`Bookmark already exists: ${n}`, [`Use \`jj bookmark set\` or \`jj bookmark move\` to update it.`]);
        tx.view.bookmarks[n] = target.commitId;
      }
      const view = finishTx(ctx, tx, `create bookmark ${a.pos.join(', ')} pointing to commit ${target.commitId}`);
      if (view) ctx.out.push(seg(`Created ${a.pos.length} bookmarks pointing to `), ...new Formatter(s, view).summary(target));
      ctx.explain = { key: 'bookmark-create', params: { name: a.pos[0], change: target.changeId.slice(0, 8) } };
      return;
    }
    case 'set':
    case 's':
    case 'move':
    case 'm': {
      const isSet = sub.startsWith('s');
      const a = parseArgs(rest, [REV, { long: 'from', short: 'f', value: true }, { long: 'allow-backwards', short: 'B' }], `bookmark ${isSet ? 'set' : 'move'}`);
      const target = one(ctx, a.get('revision') ?? (isSet ? '@' : missing('bookmark move', '--to <REVSET>')));
      let names = a.pos;
      if (!isSet && a.has('from')) {
        const from = evalRevset(s, a.get('from')!);
        names = Object.entries(s.view.bookmarks).filter(([, v]) => from.has(v)).map(([k]) => k);
      }
      if (!names.length) missing(`bookmark ${isSet ? 'set' : 'move'}`, '<NAMES>...');
      const tx = s.tx();
      let created = 0;
      let moved = 0;
      for (const n of names) {
        validName(n);
        const cur = tx.view.bookmarks[n];
        if (cur === undefined) {
          if (!isSet) throw new JjError(`No such bookmark: ${n}`);
          created++;
        } else {
          if (cur === target.commitId) continue;
          if (!a.has('allow-backwards') && !isAncestor(s, cur, target.commitId))
            throw new JjError(`Refusing to move bookmark backwards or sideways: ${n}`, ['Use --allow-backwards to allow it.']);
          moved++;
        }
        tx.view.bookmarks[n] = target.commitId;
      }
      const view = finishTx(ctx, tx, `point bookmark ${names.join(', ')} to commit ${target.commitId}`);
      if (view) {
        const f = new Formatter(s, view);
        if (created) ctx.out.push(seg(`Created ${created} bookmarks pointing to `), ...f.summary(target));
        if (moved) ctx.out.push(seg(`Moved ${moved} bookmarks to `), ...f.summary(target));
      }
      ctx.explain = { key: 'bookmark-move', params: { name: names[0], change: target.changeId.slice(0, 8) } };
      return;
    }
    case 'delete':
    case 'd':
    case 'forget':
    case 'f': {
      const forget = sub.startsWith('f');
      const a = parseArgs(rest, [], `bookmark ${forget ? 'forget' : 'delete'}`);
      if (!a.pos.length) missing('bookmark delete', '<NAMES>...');
      const tx = s.tx();
      for (const n of a.pos) {
        if (!(n in tx.view.bookmarks)) throw new JjError(`No such bookmark: ${n}`);
        delete tx.view.bookmarks[n];
        if (forget) {
          delete tx.view.remoteBookmarks[`${n}@origin`];
          tx.view.tracked = tx.view.tracked.filter((t) => t !== n);
        }
      }
      if (finishTx(ctx, tx, `${forget ? 'forget' : 'delete'} bookmark ${a.pos.join(', ')}`))
        ctx.out.text(`${forget ? 'Forgot' : 'Deleted'} ${a.pos.length} bookmarks.`);
      ctx.explain = { key: forget ? 'bookmark-forget' : 'bookmark-delete', params: { name: a.pos[0] } };
      return;
    }
    case 'rename':
    case 'r': {
      const a = parseArgs(rest, [], 'bookmark rename');
      const [from, to] = a.pos;
      if (!from || !to) missing('bookmark rename', '<OLD> <NEW>');
      validName(to);
      const tx = s.tx();
      if (!(from in tx.view.bookmarks)) throw new JjError(`No such bookmark: ${from}`);
      if (to in tx.view.bookmarks) throw new JjError(`Bookmark already exists: ${to}`);
      tx.view.bookmarks[to] = tx.view.bookmarks[from];
      delete tx.view.bookmarks[from];
      finishTx(ctx, tx, `rename bookmark ${from} to ${to}`);
      ctx.explain = { key: 'bookmark-rename', params: { name: to } };
      return;
    }
    case 'track':
    case 't':
    case 'untrack': {
      const track = sub !== 'untrack';
      const a = parseArgs(rest, [], `bookmark ${sub}`);
      if (!a.pos.length) missing(`bookmark ${sub}`, '<BOOKMARK@REMOTE>...');
      const tx = s.tx();
      for (const full of a.pos) {
        const ref = full.includes('@') ? full : `${full}@origin`;
        const name = ref.slice(0, ref.lastIndexOf('@'));
        const remoteTarget = tx.view.remoteBookmarks[ref];
        if (!remoteTarget) throw new JjError(`No such remote bookmark: ${ref}`);
        if (track) {
          if (tx.view.tracked.includes(name)) {
            ctx.out.warn(`Remote bookmark already tracked: ${ref}`);
            continue;
          }
          tx.view.tracked.push(name);
          if (!(name in tx.view.bookmarks)) tx.view.bookmarks[name] = remoteTarget;
        } else tx.view.tracked = tx.view.tracked.filter((t) => t !== name);
      }
      if (finishTx(ctx, tx, `${track ? 'track' : 'untrack'} remote bookmark ${a.pos.join(', ')}`))
        ctx.out.text(`${track ? 'Started' : 'Stopped'} tracking ${a.pos.length} remote bookmarks.`);
      ctx.explain = { key: track ? 'bookmark-track' : 'bookmark-untrack', params: { name: a.pos[0] } };
      return;
    }
    case 'list':
    case 'l':
    case undefined: {
      const a = parseArgs(rest, [{ long: 'all-remotes', short: 'a', aliases: ['all'] }, { long: 'tracked', short: 't' }], 'bookmark list');
      const v = s.view;
      const f = new Formatter(s);
      const names = new Set([...Object.keys(v.bookmarks), ...Object.keys(v.remoteBookmarks).map((k) => k.slice(0, k.lastIndexOf('@')))]);
      for (const n of [...names].sort()) {
        const local = v.bookmarks[n];
        const remote = v.remoteBookmarks[`${n}@origin`];
        const tracked = v.tracked.includes(n);
        if (local) ctx.out.push(seg(n, 'bookmark'), seg(': '), ...f.summary(s.get(local), false));
        else if (remote && tracked) ctx.out.push(seg(n, 'bookmark'), seg(' (deleted)', 'dim'));
        if (remote && (tracked || a.has('all-remotes'))) {
          const label = local || tracked ? `  @origin` : `${n}@origin`;
          const rel = local && remote !== local ? aheadBehind(s, local, remote) : '';
          ctx.out.push(seg(label, 'bookmark'), seg(rel ? ` ${rel}: ` : ': '), ...f.summary(s.get(remote), false));
        }
      }
      ctx.explain = { key: 'bookmark-list' };
      return;
    }
    default:
      throw new JjError(`unrecognized subcommand '${sub}'`, ['Try: create, set, move, delete, forget, rename, track, untrack, list']);
  }
}

function aheadBehind(s: Session, local: string, remote: string): string {
  const la = s.ancestors([local]);
  const ra = s.ancestors([remote]);
  const ahead = [...la].filter((x) => !ra.has(x)).length;
  const behind = [...ra].filter((x) => !la.has(x)).length;
  if (ahead && behind) return `(ahead by ${ahead} commits, behind by ${behind} commits)`;
  if (ahead) return `(ahead by ${ahead} commits)`;
  if (behind) return `(behind by ${behind} commits)`;
  return '';
}

// ---------------------------------------------------------------------------
// git fetch / push
// ---------------------------------------------------------------------------

function requireRemote(s: Session) {
  if (!s.remote) throw new JjError('No git remote named \'origin\'', ['This scenario has no remote. Try a lesson with a remote (Bookmarks & remotes).']);
  return s.remote;
}

export function git(ctx: Ctx, argv: string[]): void {
  const [sub, ...rest] = argv;
  const s = ctx.s;
  switch (sub) {
    case 'init':
      throw new JjError('The playground already has a repository', ['`jj git init` creates a new repo in a real terminal. Here, use the reset button to start over.']);
    case 'remote': {
      if (rest[0] === 'list' || !rest.length) {
        if (s.remote) ctx.out.text('origin https://example.com/team/project.git');
        return;
      }
      throw new JjError('The simulated remote cannot be changed');
    }
    case 'fetch': {
      parseArgs(rest, [{ long: 'remote', value: true }, { long: 'all-remotes' }, { long: 'branch', short: 'b', value: true }], 'git fetch');
      const remote = requireRemote(s);
      const tx = s.tx();
      const v = tx.view;
      const lines: string[] = [];
      const names = new Set([...Object.keys(remote.bookmarks), ...Object.keys(v.remoteBookmarks).map((k) => k.slice(0, k.lastIndexOf('@')))]);
      for (const n of [...names].sort()) {
        const key = `${n}@origin`;
        const before = v.remoteBookmarks[key];
        const after = remote.bookmarks[n];
        if (before === after) continue;
        const tracked = v.tracked.includes(n);
        if (after === undefined) {
          delete v.remoteBookmarks[key];
          if (tracked && v.bookmarks[n] === before) delete v.bookmarks[n];
          v.tracked = v.tracked.filter((t) => t !== n);
          lines.push(`bookmark: ${key.padEnd(16)} [deleted] ${tracked ? 'tracked' : 'untracked'}`);
          continue;
        }
        v.remoteBookmarks[key] = after;
        if (tracked) {
          const local = v.bookmarks[n];
          if (local === undefined || local === before) v.bookmarks[n] = after;
          else if (!isAncestor(s, after, local)) {
            ctx.out.warn(`Bookmark ${n} has diverged from ${key}; keeping the local position.`);
          }
        }
        lines.push(`bookmark: ${key.padEnd(16)} [${before ? 'updated' : 'new'}] ${tracked ? 'tracked' : 'untracked'}`);
      }
      ctx.out.text('Fetching from Git remotes: origin');
      for (const l of lines) ctx.out.text(l);
      const view = finishTx(ctx, tx, 'fetch from git remote(s) origin');
      void view;
      ctx.explain = { key: 'git-fetch', params: { n: lines.length } };
      return;
    }
    case 'push':
      return push(ctx, rest);
    case 'clone':
      throw new JjError('The playground already has a repository', ['In a real terminal: `jj git clone <url>`']);
    default:
      throw new JjError(`unrecognized subcommand '${sub ?? ''}'`, ['Try: jj git fetch, jj git push']);
  }
}

function push(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(
    argv,
    [
      { long: 'bookmark', short: 'b', value: true, aliases: ['branch'] },
      { long: 'change', short: 'c', value: true },
      { long: 'all' },
      { long: 'tracked' },
      { long: 'deleted' },
      { long: 'revisions', short: 'r', value: true },
      { long: 'allow-new', short: 'N' },
      { long: 'dry-run' },
      { long: 'remote', value: true },
    ],
    'git push',
  );
  const s = ctx.s;
  const remote = requireRemote(s);
  const tx = s.tx();
  const v = tx.view;
  let names: string[] = [];
  const explicit = new Set<string>();
  for (const b of a.all('bookmark')) {
    if (!(b in v.bookmarks) && !(`${b}@origin` in v.remoteBookmarks)) throw new JjError(`No such bookmark: ${b}`);
    names.push(b);
    explicit.add(b);
  }
  for (const r of a.all('change')) {
    const c = one(ctx, r);
    const name = `push-${c.changeId.slice(0, 12)}`;
    if (!(name in v.bookmarks)) {
      ctx.out.text(`Creating bookmark ${name} for revision ${c.changeId.slice(0, 8)}`);
      v.bookmarks[name] = c.commitId;
    }
    names.push(name);
    explicit.add(name);
  }
  for (const r of a.all('revisions')) {
    const set = evalRevset(s, r);
    for (const [n, t] of Object.entries(v.bookmarks)) if (set.has(t)) names.push(n);
  }
  if (a.has('all')) names.push(...Object.keys(v.bookmarks));
  if (a.has('tracked')) names.push(...v.tracked);
  if (a.has('deleted')) names.push(...v.tracked.filter((n) => !(n in v.bookmarks)));
  if (!names.length && !a.has('all') && !a.has('tracked') && !a.has('deleted') && !a.has('revisions') && !a.has('change')) {
    // Default: bookmarks in remote_bookmarks(remote=origin)..@
    const range = evalRevset(s, 'remote_bookmarks(remote=origin)..@');
    for (const [n, t] of Object.entries(v.bookmarks)) if (range.has(t)) names.push(n);
    if (!names.length) {
      ctx.out.warn('No bookmarks found in the default push revset: remote_bookmarks(remote=origin)..@');
      ctx.out.text('Nothing changed.');
      return;
    }
  }
  names = [...new Set(names)].sort();
  type Update = { name: string; from?: string; to?: string; kind: string };
  const updates: Update[] = [];
  const allowNew = a.has('allow-new') || a.has('all');
  for (const n of names) {
    const local = v.bookmarks[n];
    const known = v.remoteBookmarks[`${n}@origin`];
    if (local === known) continue;
    if (!known && !v.tracked.includes(n) && !explicit.has(n) && !allowNew) {
      ctx.out.warn(`Refusing to create new remote bookmark ${n}@origin`);
      ctx.out.hint(`Run \`jj bookmark track ${n}@origin\` and try again.`);
      continue;
    }
    if (local === undefined) updates.push({ name: n, from: known, kind: 'delete' });
    else if (!known) updates.push({ name: n, to: local, kind: 'add' });
    else if (isAncestor(s, known, local)) updates.push({ name: n, from: known, to: local, kind: 'move forward' });
    else if (isAncestor(s, local, known)) updates.push({ name: n, from: known, to: local, kind: 'move backward' });
    else updates.push({ name: n, from: known, to: local, kind: 'move sideways' });
  }
  if (!updates.length) {
    ctx.out.text('Nothing changed.');
    return;
  }
  // Safety checks on the commits being pushed.
  const f = new Formatter(s);
  for (const u of updates) {
    if (!u.to) continue;
    const toPush = [...s.ancestors([u.to])].filter((id) => !Object.values(v.remoteBookmarks).some((r) => s.ancestors([r]).has(id)));
    for (const id of toPush) {
      const c: Commit = s.get(id);
      if (s.isConflicted(c)) throw new JjError(`Won't push commit ${id.slice(0, 12)} since it has conflicts`, [`Rejected commit: ${c.changeId.slice(0, 8)} ${id.slice(0, 8)} ${firstLine(c.description)}`]);
      if (!c.description) throw new JjError(`Won't push commit ${id.slice(0, 12)} since it has no description`, [`Rejected commit: ${c.changeId.slice(0, 8)} ${id.slice(0, 8)} (no description set)`, 'Describe it first with `jj describe`.']);
    }
    // Stale info: remote moved since we last fetched.
    if (remote.bookmarks[u.name] !== u.from) {
      throw new JjError('Failed to push some bookmarks', [
        `The following references unexpectedly moved on the remote:\n  refs/heads/${u.name} (reason: stale info)`,
        'Try fetching from the remote, then make the bookmark point to where you want it to be, and push again.',
      ]);
    }
  }
  ctx.out.text('Changes to push to origin:');
  for (const u of updates) {
    const det =
      u.kind === 'add' ? `[add to ${u.to!.slice(0, 12)}]` : u.kind === 'delete' ? `[delete from ${u.from!.slice(0, 12)}]` : `[${u.kind} from ${u.from!.slice(0, 12)} to ${u.to!.slice(0, 12)}]`;
    ctx.out.text(`  bookmark: ${u.name} ${det}`);
  }
  void f;
  if (a.has('dry-run')) {
    ctx.out.text('Dry-run requested, not pushing.');
    return;
  }
  for (const u of updates) {
    const key = `${u.name}@origin`;
    if (u.kind === 'delete') {
      delete remote.bookmarks[u.name];
      delete v.remoteBookmarks[key];
      v.tracked = v.tracked.filter((t) => t !== u.name);
    } else {
      remote.bookmarks[u.name] = u.to!;
      v.remoteBookmarks[key] = u.to!;
      if (!v.tracked.includes(u.name)) v.tracked.push(u.name);
    }
  }
  finishTx(ctx, tx, `push bookmark${updates.length > 1 ? 's' : ''} ${updates.map((u) => u.name).join(', ')} to git remote origin`);
  ctx.explain = { key: 'git-push', params: { name: updates[0].name, n: updates.length } };
}

// ---------------------------------------------------------------------------
// Operation log
// ---------------------------------------------------------------------------

export function operation(ctx: Ctx, argv: string[]): void {
  const [sub, ...rest] = argv;
  const s = ctx.s;
  switch (sub) {
    case 'log':
    case undefined: {
      const a = parseArgs(rest, [{ long: 'limit', short: 'n', value: true }], 'op log');
      const limit = Number(a.get('limit') ?? Infinity);
      const ops = [...s.ops].reverse().slice(0, limit);
      ops.forEach((op, i) => {
        const isHead = i === 0;
        const last = i === ops.length - 1 && ops.length === s.ops.length;
        ctx.out.push(seg(isHead ? '@' : '○', isHead ? 'wc' : 'node'), seg('  '), seg(op.id, 'op-id'), seg(' learner@sim ', 'author'), seg(fmtAgo(s.clock - op.time), 'time'));
        const g = last ? '   ' : '│  ';
        ctx.out.push(seg(g, 'graph'), seg(op.description));
        ctx.out.push(seg(g, 'graph'), seg(`args: ${op.args}`, 'dim'));
      });
      ctx.explain = { key: 'op-log' };
      return;
    }
    case 'restore': {
      const a = parseArgs(rest, [], 'op restore');
      if (!a.pos[0]) missing('op restore', '<OPERATION>');
      const idx = s.opById(a.pos[0]);
      const target = s.ops[idx];
      const before = s.view;
      if (viewsEqual(before, target.view)) {
        ctx.out.text('Nothing changed.');
        return;
      }
      s.recordOp(target.view, `restore to operation ${target.id}`, ctx.line);
      ctx.out.text(`Restored to operation: ${target.id} ${target.description}`);
      reportWcChange(ctx, before, target.view);
      ctx.explain = { key: 'op-restore', params: { op: target.id } };
      return;
    }
    case 'show': {
      const idx = s.opById(rest[0] ?? s.headOp.id);
      const op = s.ops[idx];
      ctx.out.push(seg(op.id, 'op-id'), seg(' ' + op.description));
      ctx.out.text(`args: ${op.args}`, 'dim');
      return;
    }
    case 'undo':
      return undo(ctx, rest);
    default:
      throw new JjError(`unrecognized subcommand '${sub}'`, ['Try: jj op log, jj op restore <id>']);
  }
}

function fmtAgo(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m <= 0) return 'now';
  if (m === 1) return '1 minute ago';
  if (m < 60) return `${m} minutes ago`;
  return `${Math.round(m / 60)} hours ago`;
}

function opLine(s: Session, idx: number): string {
  const op = s.ops[idx];
  return `${op.id} ${op.description}`;
}

export function undo(ctx: Ctx, argv: string[]): void {
  parseArgs(argv, [], 'undo');
  const s = ctx.s;
  const cur = s.logicalHead;
  const prev = s.ops[cur].prevLogical;
  if (prev === null) throw new JjError('Cannot undo root operation');
  const before = s.view;
  const undone = cur;
  s.redoStack.push(undone);
  const redo = [...s.redoStack];
  s.recordOp(s.ops[prev].view, `undo operation ${s.ops[undone].id}`, ctx.line, 'undo');
  s.logicalHead = prev;
  s.redoStack = redo;
  ctx.out.text(`Undid operation: ${opLine(s, undone)}`);
  ctx.out.text(`Restored to operation: ${opLine(s, prev)}`);
  reportWcChange(ctx, before, s.view);
  ctx.explain = { key: 'undo', params: { what: s.ops[undone].description } };
}

export function redo(ctx: Ctx, argv: string[]): void {
  parseArgs(argv, [], 'redo');
  const s = ctx.s;
  const target = s.redoStack.pop();
  if (target === undefined) throw new JjError('Nothing to redo');
  const before = s.view;
  const rest = [...s.redoStack];
  s.recordOp(s.ops[target].view, `redo operation ${s.ops[target].id}`, ctx.line, 'redo');
  s.logicalHead = target;
  s.redoStack = rest;
  ctx.out.text(`Redid operation: ${opLine(s, target)}`);
  reportWcChange(ctx, before, s.view);
  ctx.explain = { key: 'redo', params: { what: s.ops[target].description } };
}

export function evolog(ctx: Ctx, argv: string[]): void {
  const a = parseArgs(argv, [{ long: 'revision', short: 'r', value: true }], 'evolog');
  const s = ctx.s;
  const c = one(ctx, a.get('revision') ?? '@');
  const f = new Formatter(s);
  const visible = s.visibleIds();
  const chain: Commit[] = [];
  const stack = [c.commitId];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const x = s.get(id);
    chain.push(x);
    stack.push(...x.predecessors);
  }
  chain.forEach((x, i) => {
    const isWc = x.commitId === s.view.wc;
    const hidden = !visible.has(x.commitId);
    const glyph = isWc ? '@' : s.isConflicted(x) ? '×' : '○';
    const meta = [seg(glyph, isWc ? 'wc' : 'node'), seg('  '), ...f.changeId(x), ...(hidden ? [seg(' hidden', 'dim')] : []), seg(' '), seg(x.author, 'author'), seg(' '), ...f.commitId(x)];
    ctx.out.push(...meta);
    const g = i === chain.length - 1 ? '   ' : '│  ';
    ctx.out.push(seg(g, 'graph'), ...(s.isEmpty(x) ? [seg('(empty) ', 'empty')] : []), f.descSeg(x));
    const op = s.commitOp.get(x.commitId);
    const opObj = s.ops.find((o) => o.id === op);
    if (opObj) ctx.out.push(seg(g, 'graph'), seg(`-- operation ${opObj.id} ${opObj.description}`, 'dim'));
  });
  ctx.explain = { key: 'evolog', params: { n: chain.length } };
}

export type { View };
