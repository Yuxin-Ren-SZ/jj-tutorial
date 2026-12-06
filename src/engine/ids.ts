// Deterministic ID generation. jj change IDs use the "reverse hex" alphabet
// (z=0 … k=15); commit IDs are lowercase hex.

const REVERSE_HEX = 'zyxwvutsrqponmlk';
const HEX = '0123456789abcdef';

export const ROOT_CHANGE_ID = 'z'.repeat(32);
export const ROOT_COMMIT_ID = '0'.repeat(40);

/** mulberry32: tiny seeded PRNG. Returns [value in [0,1), nextState]. */
export function nextRandom(state: number): [number, number] {
  let t = (state + 0x6d2b79f5) >>> 0;
  const next = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

export class IdGen {
  constructor(public state: number) {}
  private nibble(): number {
    const [v, s] = nextRandom(this.state);
    this.state = s;
    return Math.floor(v * 16);
  }
  changeId(): string {
    let s = '';
    for (let i = 0; i < 32; i++) s += REVERSE_HEX[this.nibble()];
    return s;
  }
  commitId(): string {
    let s = '';
    for (let i = 0; i < 40; i++) s += HEX[this.nibble()];
    return s;
  }
  opId(): string {
    let s = '';
    for (let i = 0; i < 12; i++) s += HEX[this.nibble()];
    return s;
  }
}

/** Length of the shortest prefix of `id` that is unique among `others`. */
export function shortestUniquePrefixLen(id: string, others: Iterable<string>): number {
  let len = 1;
  for (const o of others) {
    if (o === id) continue;
    let i = 0;
    while (i < id.length && i < o.length && id[i] === o[i]) i++;
    len = Math.max(len, i + 1);
  }
  return Math.min(len, id.length);
}
