// Turns a Session into positioned nodes/edges for the SVG commit graph.
import { displayParents } from '../engine/format';
import { layoutGraph, orderNodes, type GraphInput } from '../engine/graph';
import { ROOT_COMMIT_ID, shortestUniquePrefixLen } from '../engine/ids';
import type { Session } from '../engine/repo';
import { evalRevset } from '../engine/revset';
import { diffTrees, fileText } from '../engine/tree';

export const ROW = 52;
export const LANE = 26;
export const PAD = 18;

export interface GNode {
  key: string;
  commitId: string;
  changeId: string;
  changePrefix: number;
  commitPrefix: number;
  row: number;
  col: number;
  x: number;
  y: number;
  desc: string;
  empty: boolean;
  conflict: boolean;
  immutable: boolean;
  wc: boolean;
  root: boolean;
  bookmarks: string[];
  author: string;
  files: { status: string; path: string }[];
  parents: string[]; // change ids (short)
  pending: boolean;
  matched: boolean;
}

export interface GEdge {
  key: string;
  d: string;
  elided: boolean;
  lane: number;
}

export interface GraphModel {
  nodes: GNode[];
  edges: GEdge[];
  lanes: number;
  height: number;
  matchCount: number | null;
  error?: string;
}

const xOf = (col: number) => PAD + col * LANE;
const yOf = (row: number) => row * ROW + ROW / 2;

function edgePath(fc: number, fr: number, lane: number, tc: number, tr: number): string {
  const x1 = xOf(fc);
  const y1 = yOf(fr);
  const xl = xOf(lane);
  const x2 = xOf(tc);
  const y2 = yOf(tr);
  let d = `M ${x1} ${y1}`;
  let y = y1;
  if (lane !== fc) {
    d += ` C ${x1} ${y1 + ROW * 0.45}, ${xl} ${y1 + ROW * 0.05}, ${xl} ${y1 + ROW * 0.5}`;
    y = y1 + ROW * 0.5;
  }
  const yEnd = lane !== tc ? y2 - ROW * 0.5 : y2;
  if (yEnd > y) d += ` L ${xl} ${yEnd}`;
  if (lane !== tc) d += ` C ${xl} ${y2 - ROW * 0.05}, ${x2} ${y2 - ROW * 0.45}, ${x2} ${y2}`;
  return d;
}

export function buildGraphModel(s: Session, opts: { revset?: string; highlight?: string } = {}): GraphModel {
  const view = s.view;
  const visible = s.visible(view);
  let shownIds = new Set(visible.map((c) => c.commitId));
  let error: string | undefined;
  if (opts.revset) {
    try {
      shownIds = evalRevset(s, opts.revset);
    } catch (e) {
      error = (e as Error).message;
    }
  }
  let matched: Set<string> | null = null;
  if (opts.highlight && opts.highlight.trim()) {
    try {
      matched = evalRevset(s, opts.highlight);
    } catch (e) {
      error = (e as Error).message;
    }
  }
  const shown = visible.filter((c) => shownIds.has(c.commitId));
  const created = [...s.store.keys()];
  const inputs: GraphInput[] = shown.map((c) => ({ id: c.commitId, parents: displayParents(s, c, shownIds) }));
  const ordered = orderNodes(inputs, (id) => created.indexOf(id));
  const layout = layoutGraph(ordered);
  const imm = s.immutableSet(view);
  const changeIds = visible.map((c) => c.changeId);
  const commitIds = visible.map((c) => c.commitId);
  // Pending (unsnapshotted) edits in the working copy.
  let pending = false;
  if (s.workdir) {
    const wcTree = s.get(view.wc).tree;
    const disk = s.workdir;
    const keys = new Set([...Object.keys(disk), ...Object.keys(wcTree)]);
    pending = [...keys].some((k) => disk[k] !== (wcTree[k] === undefined ? undefined : fileText(wcTree[k])));
  }
  const seenKeys = new Map<string, number>();
  const nodes: GNode[] = layout.rows.map((row) => {
    const c = s.get(row.id);
    const n = seenKeys.get(c.changeId) ?? 0;
    seenKeys.set(c.changeId, n + 1);
    return {
      key: n ? `${c.changeId}~${n}` : c.changeId,
      commitId: c.commitId,
      changeId: c.changeId,
      changePrefix: shortestUniquePrefixLen(c.changeId, changeIds),
      commitPrefix: shortestUniquePrefixLen(c.commitId, commitIds),
      row: row.row,
      col: row.col,
      x: xOf(row.col),
      y: yOf(row.row),
      desc: c.description.split('\n')[0],
      empty: s.isEmpty(c),
      conflict: s.isConflicted(c),
      immutable: imm.has(c.commitId),
      wc: c.commitId === view.wc,
      root: c.commitId === ROOT_COMMIT_ID,
      bookmarks: s.bookmarkLabels(c.commitId, view),
      author: c.author,
      files: c.commitId === ROOT_COMMIT_ID ? [] : diffTrees(s.parentTree(c.parents), c.tree).map((f) => ({ status: f.status, path: f.path })),
      parents: c.parents.map((p) => s.get(p).changeId.slice(0, 8)),
      pending: pending && c.commitId === view.wc,
      matched: matched ? matched.has(c.commitId) : true,
    };
  });
  const keyOf = new Map(nodes.map((n) => [n.commitId, n.key]));
  const edges: GEdge[] = layout.edges.map((e) => {
    if (e.to === null) {
      const x = xOf(e.fromCol);
      const y = yOf(e.fromRow);
      return { key: `${keyOf.get(e.from)}->∅`, d: `M ${x} ${y} L ${x} ${y + ROW * 0.6}`, elided: true, lane: e.fromCol };
    }
    return {
      key: `${keyOf.get(e.from)}->${keyOf.get(e.to)}`,
      d: edgePath(e.fromCol, e.fromRow, e.lane, e.toCol, e.toRow),
      elided: e.elided,
      lane: e.lane,
    };
  });
  return {
    nodes,
    edges,
    lanes: layout.width,
    height: Math.max(1, layout.rows.length) * ROW,
    matchCount: matched ? matched.size : null,
    error,
  };
}
