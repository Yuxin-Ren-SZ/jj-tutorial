// Terminal output formatting (styled segments) that mimics jj 0.48.
import { orderNodes, layoutGraph, renderTextGraph, type GraphInput } from './graph';
import { ROOT_COMMIT_ID, shortestUniquePrefixLen } from './ids';
import type { Commit, View } from './model';
import { firstLine, type Session } from './repo';

export type Seg = { t: string; c?: string };
export type Line = Seg[];

/**
 * Width (in columns) a wrapped continuation of `line` should be indented by:
 * past the graph gutter for `jj log` rows, otherwise a small hanging indent.
 */
export function hangingIndent(line: Line): number {
  const text = line.map((s) => s.t).join('');
  const m = /^[\s│├┤╮╯╭╰─┬┴┼○◆@×~]+/.exec(text);
  const graph = m && /[^\s]/.test(m[0]) ? m[0].length : 0;
  return Math.min(Math.max(graph, 2), 24);
}

export const seg = (t: string, c?: string): Seg => ({ t, c });

export class Out {
  lines: Line[] = [];
  push(...segs: (Seg | string)[]): void {
    this.lines.push(segs.map((s) => (typeof s === 'string' ? { t: s } : s)));
  }
  text(s: string, c?: string): void {
    for (const l of s.split('\n')) this.push(seg(l, c));
  }
  error(msg: string): void {
    this.push(seg('Error: ', 'error'), seg(msg));
  }
  warn(msg: string): void {
    this.push(seg('Warning: ', 'warning'), seg(msg));
  }
  hint(msg: string): void {
    const [first, ...rest] = msg.split('\n');
    this.push(seg('Hint: ', 'hint'), seg(first));
    for (const r of rest) this.push(seg(r));
  }
}

export function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

export class Formatter {
  private changeIds: string[];
  private commitIds: string[];
  constructor(
    public s: Session,
    public view: View = s.view,
  ) {
    const vis = s.visible(view);
    this.changeIds = vis.map((c) => c.changeId);
    this.commitIds = vis.map((c) => c.commitId);
  }

  changeId(c: Commit, len = 8): Seg[] {
    const n = Math.min(len, shortestUniquePrefixLen(c.changeId, this.changeIds));
    return [seg(c.changeId.slice(0, n), 'change-prefix'), seg(c.changeId.slice(n, len), 'change-rest')];
  }

  commitId(c: Commit, len = 8): Seg[] {
    const n = Math.min(len, shortestUniquePrefixLen(c.commitId, this.commitIds));
    return [seg(c.commitId.slice(0, n), 'commit-prefix'), seg(c.commitId.slice(n, len), 'commit-rest')];
  }

  /** e.g. `oxkzxksu 01693a76 feat | (conflict) (empty) side B` */
  summary(c: Commit, withBookmarks = true): Seg[] {
    const out: Seg[] = [...this.changeId(c), seg(' '), ...this.commitId(c)];
    const bms = withBookmarks ? this.s.bookmarkLabels(c.commitId, this.view) : [];
    if (bms.length) out.push(seg(' '), seg(bms.join(' '), 'bookmark'), seg(' |'));
    if (this.s.isConflicted(c)) out.push(seg(' '), seg('(conflict)', 'conflict'));
    if (this.s.isEmpty(c)) out.push(seg(' '), seg('(empty)', 'empty'));
    out.push(seg(' '));
    out.push(this.descSeg(c));
    return out;
  }

  descSeg(c: Commit): Seg {
    if (c.commitId === ROOT_COMMIT_ID) return seg('(no description set)', 'desc-none');
    const d = firstLine(c.description);
    return d ? seg(d) : seg('(no description set)', 'desc-none');
  }

  glyph(c: Commit, immutable: Set<string>): string {
    if (c.commitId === this.view.wc) return '@';
    if (immutable.has(c.commitId)) return '◆';
    if (this.s.isConflicted(c)) return '×';
    return '○';
  }

  /** Render `jj log` for the given set of commit ids. */
  log(ids: Set<string>): Line[] {
    const s = this.s;
    const vis = s.visible(this.view);
    const shown = vis.filter((c) => ids.has(c.commitId));
    const shownSet = new Set(shown.map((c) => c.commitId));
    const created = [...s.store.keys()];
    const inputs: GraphInput[] = shown.map((c) => ({ id: c.commitId, parents: displayParents(s, c, shownSet) }));
    const ordered = orderNodes(inputs, (id) => created.indexOf(id));
    const layout = layoutGraph(ordered);
    const imm = s.immutableSet(this.view);
    const text = renderTextGraph(layout, (id) => this.glyph(s.get(id), imm));
    const lines: Line[] = [];
    layout.rows.forEach((row, i) => {
      const c = s.get(row.id);
      const t = text[i];
      const w = Math.max(t.nodeLine.length, t.descLine.length);
      const g = t.nodeLine.padEnd(w);
      const glyphCls = c.commitId === this.view.wc ? 'wc' : imm.has(c.commitId) ? 'immutable' : s.isConflicted(c) ? 'conflict' : 'node';
      const nodeSegs = colorGlyph(g, row.col, glyphCls);
      const meta: Seg[] = [seg('  '), ...this.changeId(c)];
      if (c.commitId === ROOT_COMMIT_ID) meta.push(seg(' '), seg('root()', 'root'));
      else meta.push(seg(' '), seg(c.author, 'author'), seg(' '), seg(fmtTime(c.timestamp), 'time'));
      const bms = s.bookmarkLabels(c.commitId, this.view);
      if (bms.length) meta.push(seg(' '), seg(bms.join(' '), 'bookmark'));
      meta.push(seg(' '), ...this.commitId(c));
      if (s.isConflicted(c)) meta.push(seg(' '), seg('(conflict)', 'conflict'));
      lines.push([...nodeSegs, ...meta]);
      if (c.commitId !== ROOT_COMMIT_ID) {
        const d: Seg[] = [seg(t.descLine.padEnd(w) + '  ', 'graph')];
        if (s.isEmpty(c)) d.push(seg('(empty)', 'empty'), seg(' '));
        d.push(this.descSeg(c));
        lines.push(d);
      } else if (t.descLine.trim()) lines.push([seg(t.descLine, 'graph')]);
      for (const a of t.after) lines.push([seg(a.graph, 'graph'), ...(a.text ? [seg('  ' + a.text, 'dim')] : [])]);
    });
    return lines;
  }
}

function colorGlyph(g: string, col: number, cls: string): Seg[] {
  const pos = col * 2;
  return [seg(g.slice(0, pos), 'graph'), seg(g.slice(pos, pos + 1), cls), seg(g.slice(pos + 1), 'graph')];
}

/** Parents to draw, skipping over commits not in `shown` (elided). */
export function displayParents(s: Session, c: Commit, shown: Set<string>): GraphInput['parents'] {
  const out: GraphInput['parents'] = [];
  const seen = new Set<string>();
  for (const p of c.parents) {
    if (shown.has(p)) {
      if (!seen.has(p)) out.push({ id: p, elided: false });
      seen.add(p);
      continue;
    }
    // Find nearest shown ancestors through hidden ones.
    const found: string[] = [];
    const stack = [p];
    const visited = new Set<string>();
    while (stack.length) {
      const x = stack.pop()!;
      if (visited.has(x)) continue;
      visited.add(x);
      if (shown.has(x)) {
        found.push(x);
        continue;
      }
      stack.push(...s.get(x).parents);
    }
    // Drop found ancestors that are ancestors of other found ones.
    const minimal = found.filter((f) => !found.some((g) => g !== f && s.ancestors([g]).has(f)));
    if (!minimal.length) {
      if (!out.some((o) => o.id === null)) out.push({ id: null, elided: true });
    }
    for (const m of minimal) {
      if (!seen.has(m)) out.push({ id: m, elided: true });
      seen.add(m);
    }
  }
  return out;
}
