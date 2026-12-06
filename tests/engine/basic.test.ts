import { describe, expect, it } from 'vitest';
import { Session, fail, sh, shape } from './helpers';

const fresh = () => new Session({ seed: 1 });

describe('working copy as a commit', () => {
  it('snapshots edits into @ on the next jj command', () => {
    const s = fresh();
    const before = s.view.wc;
    sh(s, 'echo hi > a.txt');
    expect(s.view.wc).toBe(before); // not yet snapshotted
    const out = sh(s, 'jj st');
    expect(out[0]).toBe('Working copy changes:');
    expect(out[1]).toBe('A a.txt');
    expect(s.view.wc).not.toBe(before);
    expect(s.get(s.view.wc).changeId).toBe(s.get(before).changeId);
  });

  it('describe / new / commit build a linear chain', () => {
    const s = fresh();
    sh(s, 'echo a > a', 'jj describe -m A', 'jj new', 'echo b > b', 'jj commit -m B');
    expect(shape(s)).toEqual(['(none)@ <- B', 'A <- root', 'B <- A']);
    expect(s.isEmpty(s.get(s.view.wc))).toBe(true);
  });

  it('abandons an empty undescribed @ when moving away', () => {
    const s = fresh();
    sh(s, 'echo a > a', 'jj commit -m A', 'jj new root()');
    expect(shape(s)).toEqual(['(none)@ <- root', 'A <- root']);
  });
});

describe('rewriting', () => {
  it('auto-rebases descendants when editing an ancestor', () => {
    const s = fresh();
    sh(s, 'echo 1 > f', 'jj commit -m one', 'echo 2 > g', 'jj commit -m two');
    sh(s, 'jj edit "subject(one)"', 'echo fixed > f', 'jj new "subject(two)"');
    const two = [...s.visibleIds()].map((id) => s.get(id)).find((c) => c.description === 'two')!;
    expect(two.tree.f).toBe('fixed\n');
    expect(shape(s)).toContain('two <- one');
  });

  it('squash moves @ into its parent and starts a new empty @', () => {
    const s = fresh();
    sh(s, 'echo 1 > f', 'jj commit -m one', 'echo 2 > f', 'jj squash');
    const one = [...s.visibleIds()].map((id) => s.get(id)).find((c) => c.description === 'one')!;
    expect(one.tree.f).toBe('2\n');
    expect(s.isEmpty(s.get(s.view.wc))).toBe(true);
  });

  it('split puts selected files in the first commit', () => {
    const s = fresh();
    sh(s, 'echo a > a', 'echo b > b', 'jj describe -m both', 'jj split -m "just a" a');
    expect(shape(s)).toEqual(['both@ <- just a', 'just a <- root']);
    const first = [...s.visibleIds()].map((id) => s.get(id)).find((c) => c.description === 'just a')!;
    expect(Object.keys(first.tree)).toEqual(['a']);
  });

  it('rebase -r reorders commits in a stack', () => {
    const s = fresh();
    sh(s, 'echo a > a', 'jj commit -m A', 'echo b > b', 'jj commit -m B', 'echo c > c', 'jj commit -m C');
    sh(s, 'jj rebase -r "subject(C)" -B "subject(B)"');
    expect(shape(s)).toEqual(['(none)@ <- B', 'A <- root', 'B <- C', 'C <- A']);
  });

  it('rebase -s moves a subtree and creates first-class conflicts', () => {
    const s = fresh();
    sh(s, 'echo "1\\n2\\n3" > f', 'jj commit -m base');
    sh(s, 'echo "1\\nA\\n3" > f', 'jj commit -m sideA');
    sh(s, 'jj new "subject(base)" -m sideB', 'echo "1\\nB\\n3" > f');
    sh(s, 'jj rebase -s @ -o "subject(sideA)"');
    expect(s.isConflicted(s.get(s.view.wc))).toBe(true);
    // Resolving by editing the file
    sh(s, 'echo "1\\nAB\\n3" > f', 'jj st');
    expect(s.isConflicted(s.get(s.view.wc))).toBe(false);
  });

  it('non-overlapping edits merge cleanly', () => {
    const s = fresh();
    sh(s, 'echo "1\\n2\\n3\\n4\\n5" > f', 'jj commit -m base');
    sh(s, 'echo "X\\n2\\n3\\n4\\n5" > f', 'jj commit -m top');
    sh(s, 'jj new "subject(base)" -m bottom', 'echo "1\\n2\\n3\\n4\\nY" > f');
    sh(s, 'jj rebase -s @ -o "subject(top)"');
    expect(s.get(s.view.wc).tree.f).toBe('X\n2\n3\n4\nY\n');
  });

  it('abandon reparents children', () => {
    const s = fresh();
    sh(s, 'echo a > a', 'jj commit -m A', 'echo b > b', 'jj commit -m B', 'jj abandon "subject(A)"');
    expect(shape(s)).toEqual(['(none)@ <- B', 'B <- root']);
  });

  it('parallelize makes siblings and a merge child', () => {
    const s = fresh();
    sh(s, 'echo a > a', 'jj commit -m A', 'echo b > b', 'jj commit -m B', 'jj parallelize "subject(A)::subject(B)"');
    expect(shape(s)).toEqual(['(none)@ <- A, B', 'A <- root', 'B <- root']);
  });

  it('refuses to rewrite immutable commits', () => {
    const s = fresh();
    expect(fail(s, 'jj describe root() -m x')).toContain('immutable');
  });
});

describe('operation log', () => {
  it('undo and redo walk the op history', () => {
    const s = fresh();
    sh(s, 'jj describe -m first', 'jj describe -m second');
    sh(s, 'jj undo');
    expect(s.get(s.view.wc).description).toBe('first');
    sh(s, 'jj undo');
    expect(s.get(s.view.wc).description).toBe('');
    sh(s, 'jj redo');
    expect(s.get(s.view.wc).description).toBe('first');
  });

  it('op restore jumps to any earlier state', () => {
    const s = fresh();
    sh(s, 'jj describe -m first');
    const id = s.headOp.id;
    sh(s, 'jj new', 'jj new', 'jj op restore ' + id);
    expect(s.get(s.view.wc).description).toBe('first');
  });
});

describe('revsets', () => {
  it('evaluates ranges and functions', async () => {
    const { evalRevset } = await import('../../src/engine/revset');
    const s = fresh();
    sh(s, 'echo a > a', 'jj commit -m A', 'echo b > b', 'jj commit -m B');
    const desc = (r: string) => [...evalRevset(s, r)].map((id) => s.get(id).description || '-').sort();
    expect(desc('@-')).toEqual(['B']);
    expect(desc('::@ ~ root()')).toEqual(['-', 'A', 'B']);
    expect(desc('subject(A)::')).toEqual(['-', 'A', 'B']);
    expect(desc('description(substring:"B")')).toEqual(['B']);
    expect(desc('empty() ~ root()')).toEqual(['-']);
    expect(desc('heads(all())')).toEqual(['-']);
    expect(desc('roots(subject(A) | subject(B))')).toEqual(['A']);
  });
});
