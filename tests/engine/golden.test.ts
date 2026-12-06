// Golden tests: run the same scenario with the real `jj` binary and with the
// simulator, then compare graph *structure* (descriptions, parents, @,
// bookmarks, emptiness, conflicts). IDs differ, structure must not.
// Skipped automatically when `jj` isn't installed.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Session } from '../../src/engine/repo';
import { run } from '../../src/engine/shell';
import { ROOT_COMMIT_ID } from '../../src/engine/ids';

let hasJj = false;
try {
  execFileSync('jj', ['--version'], { stdio: 'ignore' });
  hasJj = true;
} catch {
  /* not installed */
}

type Step = { jj: string[] } | { write: [string, string] } | { rm: string };

interface Scenario {
  name: string;
  steps: Step[];
}

const j = (...args: string[]): Step => ({ jj: args });
const w = (path: string, content: string): Step => ({ write: [path, content] });

const SCENARIOS: Scenario[] = [
  {
    name: 'commit chain + squash',
    steps: [w('a', 'a\n'), j('commit', '-m', 'A'), w('b', 'b\n'), j('commit', '-m', 'B'), w('a', 'a2\n'), j('squash')],
  },
  {
    name: 'edit an ancestor auto-rebases descendants',
    steps: [w('a', '1\n'), j('commit', '-m', 'A'), w('b', '1\n'), j('commit', '-m', 'B'), j('edit', 'subject(A)'), w('a', '2\n'), j('new', 'subject(B)')],
  },
  {
    name: 'rebase -r reorder with -B',
    steps: [
      w('a', 'a\n'),
      j('commit', '-m', 'A'),
      w('b', 'b\n'),
      j('commit', '-m', 'B'),
      w('c', 'c\n'),
      j('commit', '-m', 'C'),
      j('rebase', '-r', 'subject(C)', '-B', 'subject(B)'),
    ],
  },
  {
    name: 'rebase -s into a conflict',
    steps: [
      w('f', '1\n2\n3\n'),
      j('commit', '-m', 'base'),
      w('f', '1\nA\n3\n'),
      j('commit', '-m', 'sideA'),
      j('new', 'subject(base)', '-m', 'sideB'),
      w('f', '1\nB\n3\n'),
      j('new'),
      j('rebase', '-s', 'subject(sideB)', '-o', 'subject(sideA)'),
    ],
  },
  {
    name: 'non-overlapping edits merge cleanly',
    steps: [
      w('f', '1\n2\n3\n4\n5\n'),
      j('commit', '-m', 'base'),
      w('f', 'X\n2\n3\n4\n5\n'),
      j('commit', '-m', 'top'),
      j('new', 'subject(base)', '-m', 'bottom'),
      w('f', '1\n2\n3\n4\nY\n'),
      j('rebase', '-s', '@', '-o', 'subject(top)'),
    ],
  },
  {
    name: 'split, abandon, parallelize',
    steps: [
      w('a', 'a\n'),
      w('b', 'b\n'),
      j('describe', '-m', 'both'),
      j('split', '-m', 'just a', 'a'),
      j('new'),
      w('c', 'c\n'),
      j('commit', '-m', 'C'),
      j('parallelize', 'subject("just a")::subject(C)'),
      j('abandon', 'subject(both)'),
    ],
  },
  {
    name: 'merge with jj new A B and insert with -A',
    steps: [
      w('a', 'a\n'),
      j('commit', '-m', 'A'),
      j('new', 'root()', '-m', 'B'),
      w('b', 'b\n'),
      j('new', 'subject(A)', 'subject(B)', '-m', 'M'),
      j('new', '-A', 'subject(A)', '-m', 'inserted'),
    ],
  },
  {
    name: 'bookmarks follow rewrites, undo restores',
    steps: [
      w('a', 'a\n'),
      j('commit', '-m', 'A'),
      j('bookmark', 'create', 'feat', '-r', '@-'),
      j('describe', 'feat', '-m', 'A2'),
      j('abandon', 'feat'),
      j('undo'),
    ],
  },
  {
    name: 'squash into a descendant, restore, duplicate',
    steps: [
      w('a', 'a\n'),
      j('commit', '-m', 'A'),
      w('b', 'b\n'),
      j('commit', '-m', 'B'),
      j('squash', '--from', 'subject(A)', '--into', 'subject(B)'),
      w('b', 'changed\n'),
      j('restore'),
      j('duplicate', 'subject(B)'),
    ],
  },
  {
    name: 'commit some paths, new -B, rebase -b',
    steps: [
      w('x', 'x\n'),
      w('y', 'y\n'),
      j('commit', '-m', 'X only', 'x'),
      j('describe', '-m', 'Y'),
      j('new', '-B', '@', '-m', 'before Y'),
      j('new', 'root()', '-m', 'other'),
      w('o', 'o\n'),
      j('rebase', '-b', 'subject(Y)', '-o', 'subject(other)'),
    ],
  },
  {
    name: 'absorb into a stack',
    steps: [
      w('p', 'p1\n'),
      j('commit', '-m', 'P'),
      w('q', 'q1\n'),
      j('commit', '-m', 'Q'),
      w('p', 'p2\n'),
      w('q', 'q2\n'),
      j('absorb'),
    ],
  },
  {
    name: 'abandon deletes bookmarks; resolve with :ours',
    steps: [
      w('f', '1\n'),
      j('commit', '-m', 'base'),
      w('f', 'A\n'),
      j('commit', '-m', 'A'),
      j('new', 'subject(base)', '-m', 'B'),
      w('f', 'B\n'),
      j('bookmark', 'create', 'b', '-r', '@'),
      j('rebase', '-r', '@', '-o', 'subject(A)'),
      j('resolve', '--tool', ':ours'),
      j('new', 'subject(A)', '-m', 'C'),
      j('bookmark', 'create', 'c'),
      j('abandon', 'subject(C)'),
    ],
  },
];

function realJj(sc: Scenario): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'jj-golden-'));
  const env = {
    ...process.env,
    JJ_CONFIG: '/dev/null',
    JJ_USER: 'learner',
    JJ_EMAIL: 'learner@example.com',
    JJ_EDITOR: 'true',
    EDITOR: 'true',
  };
  const jj = (args: string[]) => execFileSync('jj', args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }).toString();
  try {
    jj(['git', 'init']);
    for (const st of sc.steps) {
      if ('jj' in st) jj(st.jj);
      else if ('write' in st) {
        mkdirSync(dirname(join(dir, st.write[0])), { recursive: true });
        writeFileSync(join(dir, st.write[0]), st.write[1]);
      } else rmSync(join(dir, st.rm));
    }
    const tpl =
      'change_id.short(12) ++ "\\t" ++ description.first_line() ++ "\\t" ++ parents.map(|p| p.change_id().short(12)).join(",") ++ "\\t" ++ if(current_working_copy, "@", "") ++ "\\t" ++ local_bookmarks.map(|b| b.name()).join(",") ++ "\\t" ++ if(empty, "empty", "") ++ "\\t" ++ if(conflict, "conflict", "") ++ "\\n"';
    const out = jj(['log', '--no-graph', '-r', 'all() ~ root()', '-T', tpl]);
    return normalize(out.split('\n').filter((l) => l.length).map((l) => l.split('\t')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sim(sc: Scenario): string[] {
  const s = new Session({ seed: 3 });
  for (const st of sc.steps) {
    let line: string;
    if ('jj' in st) line = 'jj ' + st.jj.map((a) => `'${a}'`).join(' ');
    else if ('write' in st) line = `echo ${JSON.stringify(st.write[1].replace(/\n$/, '').replace(/\n/g, '\\n'))} > ${st.write[0]}`;
    else line = `rm ${st.rm}`;
    const r = run(s, line);
    if (!r.ok) throw new Error(`${line}\n${r.lines.map((l) => l.map((x) => x.t).join('')).join('\n')}`);
  }
  const rows = s
    .visible()
    .filter((c) => c.commitId !== ROOT_COMMIT_ID)
    .map((c) => [
      c.changeId.slice(0, 12),
      c.description.split('\n')[0],
      c.parents.filter((p) => p !== ROOT_COMMIT_ID).map((p) => s.get(p).changeId.slice(0, 12)).join(','),
      c.commitId === s.view.wc ? '@' : '',
      s.bookmarksAt(c.commitId).join(','),
      s.isEmpty(c) ? 'empty' : '',
      s.isConflicted(c) ? 'conflict' : '',
    ]);
  return normalize(rows);
}

/** Replace change IDs by descriptions (or "@"/"anon") so the two sides are comparable. */
function normalize(rows: string[][]): string[] {
  const rootChange = 'zzzzzzzzzzzz';
  const name = new Map<string, string>();
  for (const r of rows) name.set(r[0], r[1] || (r[3] === '@' ? '(wc)' : '(anon)'));
  return rows
    .map(([, desc, parents, wc, bms, empty, conflict]) => {
      const ps = parents
        .split(',')
        .filter((p) => p && p !== rootChange)
        .map((p) => name.get(p) ?? '?')
        .sort()
        .join('+');
      return `${desc || '(none)'}${wc} <- [${ps || 'root'}] {${bms}} ${empty} ${conflict}`.trim();
    })
    .sort();
}

describe.skipIf(!hasJj)('golden: simulator matches real jj', () => {
  for (const sc of SCENARIOS) {
    it(sc.name, () => {
      expect(sim(sc)).toEqual(realJj(sc));
    });
  }
});
