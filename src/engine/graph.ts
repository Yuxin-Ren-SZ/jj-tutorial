// Graph ordering + lane layout, shared by the text `jj log` renderer and the
// SVG commit graph.

export interface GraphInput {
  id: string;
  /** Display parents; `id: null` = elided ancestors with nothing shown below. */
  parents: { id: string | null; elided: boolean }[];
}

export interface LayoutEdge {
  from: string;
  to: string | null;
  fromRow: number;
  fromCol: number;
  toRow: number; // for to=null: fromRow + 0.5
  toCol: number;
  lane: number;
  elided: boolean;
}

export interface LayoutRow {
  id: string;
  row: number;
  col: number;
  /** Lane state before this row (lanes awaiting a commit), after joins & node. */
  lanesBefore: (string | null)[];
  lanesAfter: (string | null)[];
  /** Lanes (≠ col) that merge into this node. */
  joins: number[];
}

export interface GraphLayout {
  rows: LayoutRow[];
  edges: LayoutEdge[];
  width: number; // number of lanes
}

/**
 * jj-like order: newest head first; keep following the current branch's
 * parent while it is ready (all its children emitted).
 */
export function orderNodes(nodes: GraphInput[], created: (id: string) => number): GraphInput[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pendingChildren = new Map<string, number>();
  for (const n of nodes) pendingChildren.set(n.id, 0);
  for (const n of nodes)
    for (const p of n.parents) if (p.id && byId.has(p.id)) pendingChildren.set(p.id, (pendingChildren.get(p.id) ?? 0) + 1);
  const ready = new Set(nodes.filter((n) => pendingChildren.get(n.id) === 0).map((n) => n.id));
  const out: GraphInput[] = [];
  let last: GraphInput | null = null;
  while (ready.size) {
    let pick: string | null = null;
    if (last) {
      const p: GraphInput['parents'][number] | undefined = last.parents.find((q) => q.id && ready.has(q.id));
      if (p?.id) pick = p.id;
    }
    if (!pick) pick = [...ready].sort((a, b) => created(b) - created(a))[0];
    ready.delete(pick);
    const n: GraphInput = byId.get(pick)!;
    out.push(n);
    last = n;
    for (const p of n.parents) {
      if (!p.id || !byId.has(p.id)) continue;
      const left = (pendingChildren.get(p.id) ?? 0) - 1;
      pendingChildren.set(p.id, left);
      if (left === 0) ready.add(p.id);
    }
  }
  return out;
}

export function layoutGraph(ordered: GraphInput[]): GraphLayout {
  const lanes: (string | null)[] = [];
  const rows: LayoutRow[] = [];
  const edges: LayoutEdge[] = [];
  const pendingEdges = new Map<string, LayoutEdge[]>(); // keyed by parent id
  const rowOf = new Map<string, number>();
  const free = () => {
    const i = lanes.indexOf(null);
    if (i >= 0) return i;
    lanes.push(null);
    return lanes.length - 1;
  };
  ordered.forEach((n, r) => {
    rowOf.set(n.id, r);
    const idxs = lanes.map((l, i) => (l === n.id ? i : -1)).filter((i) => i >= 0);
    const col = idxs.length ? idxs[0] : free();
    for (const i of idxs) lanes[i] = null;
    const lanesBefore = [...lanes];
    lanesBefore[col] = n.id;
    for (const e of pendingEdges.get(n.id) ?? []) {
      e.toRow = r;
      e.toCol = col;
    }
    n.parents.forEach((p, k) => {
      if (p.id === null) {
        edges.push({ from: n.id, to: null, fromRow: r, fromCol: col, toRow: r + 0.5, toCol: col, lane: col, elided: true });
        return;
      }
      let lane = lanes.indexOf(p.id);
      if (lane < 0) {
        if (k === 0 && lanes[col] === null) lane = col;
        else {
          // Prefer a free lane to the right of col.
          lane = lanes.findIndex((l, i) => l === null && i > col);
          if (lane < 0) {
            lanes.push(null);
            lane = lanes.length - 1;
          }
        }
        lanes[lane] = p.id;
      }
      const e: LayoutEdge = { from: n.id, to: p.id, fromRow: r, fromCol: col, toRow: -1, toCol: -1, lane, elided: p.elided };
      edges.push(e);
      const list = pendingEdges.get(p.id) ?? [];
      list.push(e);
      pendingEdges.set(p.id, list);
    });
    rows.push({ id: n.id, row: r, col, lanesBefore, lanesAfter: [...lanes], joins: idxs.slice(1) });
  });
  // Trim trailing empty lanes for width.
  let width = 1;
  for (const row of rows) {
    width = Math.max(width, row.col + 1);
    row.lanesAfter.forEach((l, i) => l && (width = Math.max(width, i + 1)));
  }
  return { rows, edges, width };
}

// ---------------------------------------------------------------------------
// Text rendering (box-drawing, jj style)
// ---------------------------------------------------------------------------

const U = 1;
const D = 2;
const L = 4;
const R = 8;
const GLYPH: Record<number, string> = {
  [U]: '│', [D]: '│', [U | D]: '│',
  [U | D | R]: '├', [U | D | L]: '┤', [U | D | L | R]: '┼',
  [L | R]: '─', [L | R | D]: '┬', [L | R | U]: '┴',
  [U | R]: '╰', [U | L]: '╯', [D | R]: '╭', [D | L]: '╮',
};

function connectorLine(above: Set<number>, below: Set<number>, spans: [number, number][], width: number): string {
  const masks = new Array<number>(width).fill(0);
  const between = new Array<boolean>(width).fill(false);
  for (const i of above) masks[i] |= U;
  for (const i of below) masks[i] |= D;
  for (const [a, b] of spans) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo === hi) continue;
    masks[lo] |= R;
    masks[hi] |= L;
    for (let i = lo + 1; i < hi; i++) masks[i] |= L | R;
    for (let i = lo; i < hi; i++) between[i] = true;
  }
  let s = '';
  for (let i = 0; i < width; i++) {
    s += masks[i] ? GLYPH[masks[i]] ?? '┼' : ' ';
    if (i < width - 1) s += between[i] ? '─' : ' ';
  }
  return s.replace(/\s+$/, '');
}

function laneSet(lanes: (string | null)[]): Set<number> {
  const s = new Set<number>();
  lanes.forEach((l, i) => l !== null && s.add(i));
  return s;
}

export interface TextRow {
  /** Graph prefix for the node line, with the node glyph placeholder at `col`. */
  nodeLine: string;
  /** Graph prefix for the description line(s). */
  descLine: string;
  /** Extra lines to print after the description (connectors, `~`). */
  after: { graph: string; text?: string }[];
}

export function renderTextGraph(layout: GraphLayout, glyph: (id: string) => string): TextRow[] {
  const { rows, edges } = layout;
  const width = layout.width;
  const out: TextRow[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const nodeLanes = new Set(laneSet(row.lanesBefore));
    // Node line: verticals of lanes in lanesBefore except the node's col gets the glyph.
    let nodeLine = '';
    for (let i = 0; i < width; i++) {
      nodeLine += i === row.col ? glyph(row.id) : nodeLanes.has(i) ? '│' : ' ';
      if (i < width - 1) nodeLine += ' ';
    }
    nodeLine = nodeLine.replace(/\s+$/, '');
    // Description line: fork connectors from col to parent lanes.
    const myEdges = edges.filter((e) => e.from === row.id && e.to !== null);
    const spans: [number, number][] = myEdges.filter((e) => e.lane !== row.col).map((e) => [row.col, e.lane]);
    const toNull = edges.some((e) => e.from === row.id && e.to === null);
    const above = new Set(laneSet(row.lanesBefore));
    if (!myEdges.length && !toNull) above.delete(row.col);
    const below = laneSet(row.lanesAfter);
    if ((myEdges.length && !spans.length) || toNull) above.add(row.col);
    if (toNull) below.add(row.col);
    const after: TextRow['after'] = [];
    let descLine = connectorLine(above, below, spans, width);
    // Elided edges.
    const elidedReal = myEdges.filter((e) => e.elided);
    if (toNull || elidedReal.length) {
      let g = '';
      const lanesNow = laneSet(row.lanesAfter);
      for (let i = 0; i < width; i++) {
        const isTilde = (toNull && i === row.col && !lanesNow.has(i)) || elidedReal.some((e) => e.lane === i);
        g += isTilde ? '~' : lanesNow.has(i) ? '│' : ' ';
        if (i < width - 1) g += ' ';
      }
      after.push({ graph: g.replace(/\s+$/, ''), text: elidedReal.length ? '(elided revisions)' : undefined });
    }
    // Joins into the next row's node.
    const next = rows[r + 1];
    if (next && next.joins.length) {
      const aboveJ = laneSet(row.lanesAfter);
      const belowJ = new Set(aboveJ);
      for (const j of next.joins) belowJ.delete(j);
      const jspans: [number, number][] = next.joins.map((j) => [next.col, j]);
      const line = connectorLine(aboveJ, belowJ, jspans, width);
      if (!spans.length && !after.length) descLine = line;
      else after.push({ graph: line });
    }
    out.push({ nodeLine, descLine, after });
  }
  return out;
}
