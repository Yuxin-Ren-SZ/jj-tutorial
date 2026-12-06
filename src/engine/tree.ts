// Trees, first-class conflicts, and line-level merging.
import { isMerge, type FileValue, type Merge, type Term, type Tree } from './model';

// ---------------------------------------------------------------------------
// Line diff (LCS)
// ---------------------------------------------------------------------------

export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function joinLines(lines: string[]): string {
  return lines.length ? lines.join('\n') + '\n' : '';
}

/** A replaced region: base[bStart, bEnd) was replaced by `lines`. */
interface Hunk {
  bStart: number;
  bEnd: number;
  lines: string[];
}

export type DiffOp = { op: 'eq' | 'del' | 'add'; line: string; a?: number; b?: number };

/** LCS-based line diff from `a` to `b`. */
export function diffLines(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: 'eq', line: a[i], a: i, b: j });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ op: 'del', line: a[i], a: i });
      i++;
    } else {
      out.push({ op: 'add', line: b[j], b: j });
      j++;
    }
  }
  while (i < n) out.push({ op: 'del', line: a[i], a: i++ });
  while (j < m) out.push({ op: 'add', line: b[j], b: j++ });
  return out;
}

function hunks(base: string[], side: string[]): Hunk[] {
  const ops = diffLines(base, side);
  const result: Hunk[] = [];
  let bi = 0;
  let cur: Hunk | null = null;
  for (const o of ops) {
    if (o.op === 'eq') {
      if (cur) result.push(cur);
      cur = null;
      bi++;
    } else {
      if (!cur) cur = { bStart: bi, bEnd: bi, lines: [] };
      if (o.op === 'del') {
        cur.bEnd = ++bi;
      } else cur.lines.push(o.line);
    }
  }
  if (cur) result.push(cur);
  return result;
}

/** Text of `side` corresponding to base[s, e), given side's hunks (all inside [s,e) or outside). */
function regionText(base: string[], hs: Hunk[], s: number, e: number): string[] {
  const out: string[] = [];
  let i = s;
  for (const h of hs) {
    if (h.bEnd < s || h.bStart > e) continue;
    if (h.bStart < s || h.bEnd > e) continue;
    while (i < h.bStart) out.push(base[i++]);
    out.push(...h.lines);
    i = h.bEnd;
  }
  while (i < e) out.push(base[i++]);
  return out;
}

export type Chunk =
  | { kind: 'ok'; lines: string[] }
  | { kind: 'conflict'; base: string[]; a: string[]; b: string[] };

/** Classic diff3: merge `a` and `b` relative to `base`. */
export function diff3(baseText: string, aText: string, bText: string): Chunk[] {
  const base = splitLines(baseText);
  const a = splitLines(aText);
  const b = splitLines(bText);
  const ha = hunks(base, a).map((h) => ({ ...h, side: 'a' as const }));
  const hb = hunks(base, b).map((h) => ({ ...h, side: 'b' as const }));
  const all = [...ha, ...hb].sort((x, y) => x.bStart - y.bStart || x.bEnd - y.bEnd);
  const chunks: Chunk[] = [];
  const pushOk = (lines: string[]) => {
    if (!lines.length) return;
    const last = chunks[chunks.length - 1];
    if (last && last.kind === 'ok') last.lines.push(...lines);
    else chunks.push({ kind: 'ok', lines: [...lines] });
  };
  let pos = 0;
  let k = 0;
  while (k < all.length) {
    // Group overlapping (or touching) hunks.
    let s = all[k].bStart;
    let e = all[k].bEnd;
    const group = [all[k]];
    k++;
    // Overlapping hunks, or an insertion touching the region, form one group.
    while (k < all.length && (all[k].bStart < e || (all[k].bStart === e && (all[k].bEnd === e || s === e)))) {
      e = Math.max(e, all[k].bEnd);
      group.push(all[k]);
      k++;
    }
    pushOk(base.slice(pos, s));
    const ga = group.filter((g) => g.side === 'a');
    const gb = group.filter((g) => g.side === 'b');
    const ra = regionText(base, ga, s, e);
    const rb = regionText(base, gb, s, e);
    if (!gb.length) pushOk(ra);
    else if (!ga.length) pushOk(rb);
    else if (ra.join('\n') === rb.join('\n') && ra.length === rb.length) pushOk(ra);
    else chunks.push({ kind: 'conflict', base: base.slice(s, e), a: ra, b: rb });
    pos = e;
  }
  pushOk(base.slice(pos));
  return chunks;
}

// ---------------------------------------------------------------------------
// Merge algebra on file values
// ---------------------------------------------------------------------------

function toMerge(v: FileValue | undefined): Merge {
  if (v === undefined) return { removes: [], adds: [null] };
  if (isMerge(v)) return { removes: [...v.removes], adds: [...v.adds] };
  return { removes: [], adds: [v] };
}

/** Cancel matching add/remove pairs; resolve if possible. */
export function simplify(m: Merge): FileValue | undefined {
  const adds = [...m.adds];
  const removes = [...m.removes];
  for (let i = 0; i < removes.length; i++) {
    const j = adds.indexOf(removes[i]);
    if (j >= 0 && adds.length > 1) {
      adds.splice(j, 1);
      removes.splice(i, 1);
      i--;
    }
  }
  if (adds.length === 1) return adds[0] ?? undefined;
  // Try a line-level fold: adds[0] + (adds[i+1] - removes[i]) …
  if ([...adds, ...removes].every((t) => typeof t === 'string')) {
    let acc = adds[0] as string;
    let clean = true;
    for (let i = 0; i < removes.length; i++) {
      const chunks = diff3(removes[i] as string, acc, adds[i + 1] as string);
      if (chunks.some((c) => c.kind === 'conflict')) {
        clean = false;
        break;
      }
      acc = joinLines(chunks.flatMap((c) => (c.kind === 'ok' ? c.lines : [])));
    }
    if (clean) return acc;
  }
  return { removes, adds };
}

/** base → a and base → b; result = a + b - base. Side order: [a, b]. */
export function mergeValues(base: FileValue | undefined, a: FileValue | undefined, b: FileValue | undefined): FileValue | undefined {
  if (a === b || valueEq(a, b)) return a;
  if (valueEq(base, a)) return b;
  if (valueEq(base, b)) return a;
  const ma = toMerge(a);
  const mb = toMerge(b);
  const mbase = toMerge(base);
  return simplify({
    adds: [...ma.adds, ...mbase.removes, ...mb.adds],
    removes: [...ma.removes, ...mbase.adds, ...mb.removes],
  });
}

export function valueEq(x: FileValue | undefined, y: FileValue | undefined): boolean {
  if (x === y) return true;
  if (x === undefined || y === undefined) return false;
  if (typeof x === 'string' || typeof y === 'string') return false;
  return JSON.stringify(x) === JSON.stringify(y);
}

export function mergeTrees(base: Tree, a: Tree, b: Tree): Tree {
  const out: Record<string, FileValue> = {};
  const paths = new Set([...Object.keys(base), ...Object.keys(a), ...Object.keys(b)]);
  for (const p of [...paths].sort()) {
    const v = mergeValues(base[p], a[p], b[p]);
    if (v !== undefined) out[p] = v;
  }
  return out;
}

export function treeEq(a: Tree, b: Tree): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => valueEq(a[k], b[k]));
}

export function conflictedPaths(t: Tree): string[] {
  return Object.keys(t).filter((p) => isMerge(t[p])).sort();
}

export function hasConflict(t: Tree): boolean {
  return Object.values(t).some(isMerge);
}

// ---------------------------------------------------------------------------
// Working-copy materialization of conflicts (jj "diff" marker style)
// ---------------------------------------------------------------------------

export function materialize(v: FileValue): string {
  if (!isMerge(v)) return v;
  const { adds, removes } = v;
  if (adds.length === 2 && removes.length === 1 && adds.every((x) => x !== null) && removes[0] !== null) {
    const chunks = diff3(removes[0], adds[0] as string, adds[1] as string);
    const nConf = chunks.filter((c) => c.kind === 'conflict').length;
    let idx = 0;
    const out: string[] = [];
    for (const c of chunks) {
      if (c.kind === 'ok') out.push(...c.lines);
      else {
        idx++;
        out.push(`<<<<<<< conflict ${idx} of ${nConf}`);
        out.push('%%%%%%% diff from base to side #1');
        for (const d of diffLines(c.base, c.a)) out.push((d.op === 'eq' ? ' ' : d.op === 'del' ? '-' : '+') + d.line);
        out.push('+++++++ side #2');
        out.push(...c.b);
        out.push(`>>>>>>> conflict ${idx} of ${nConf} ends`);
      }
    }
    return joinLines(out);
  }
  // Generic fallback: whole-file snapshot style.
  const out: string[] = [`<<<<<<< conflict 1 of 1`];
  adds.forEach((t, i) => {
    out.push(`+++++++ side #${i + 1}${t === null ? ' (file absent)' : ''}`);
    if (t) out.push(...splitLines(t));
    if (i < removes.length) {
      const r = removes[i];
      out.push(`------- base${r === null ? ' (file absent)' : ''}`);
      if (r) out.push(...splitLines(r));
    }
  });
  out.push(`>>>>>>> conflict 1 of 1 ends`);
  return joinLines(out);
}

/** Snapshot: user wrote `text` over a file whose committed value is `old`. */
export function snapshotValue(old: FileValue | undefined, text: string): FileValue {
  if (isMerge(old)) {
    if (text === materialize(old) || /^<{7}( |$)/m.test(text)) return old;
  }
  return text;
}

export function fileText(v: FileValue | undefined): string | null {
  if (v === undefined) return null;
  return materialize(v);
}

/** Human description of a conflict, e.g. "2-sided conflict". */
export function conflictLabel(v: Merge): string {
  const absent = v.adds.some((t) => t === null) || v.removes.some((t) => t === null);
  return `${v.adds.length}-sided conflict${absent ? ' including 1 deletion' : ''}`;
}

export type FileChange = { path: string; status: 'A' | 'M' | 'D' | 'C'; before?: FileValue; after?: FileValue };

export function diffTrees(from: Tree, to: Tree): FileChange[] {
  const paths = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
  const out: FileChange[] = [];
  for (const p of paths) {
    const a = from[p];
    const b = to[p];
    if (valueEq(a, b)) continue;
    if (a === undefined) out.push({ path: p, status: isMerge(b) ? 'C' : 'A', after: b });
    else if (b === undefined) out.push({ path: p, status: 'D', before: a });
    else out.push({ path: p, status: isMerge(b) ? 'C' : 'M', before: a, after: b });
  }
  return out;
}

/** Restrict a tree change: take `paths` from `src`, the rest from `dst`. */
export function pickPaths(dst: Tree, src: Tree, paths: string[]): Tree {
  const out: Record<string, FileValue> = { ...dst };
  for (const p of paths) {
    if (src[p] === undefined) delete out[p];
    else out[p] = src[p];
  }
  return out;
}
