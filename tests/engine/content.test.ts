// Self-checks for tutorial content: challenge solutions solve their
// challenges, and every demo step in every lesson runs without error.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHALLENGES } from '../../src/challenges';
import { loadFixture } from '../../src/engine/fixtures';
import { run } from '../../src/engine/shell';

describe('challenges', () => {
  for (const ch of CHALLENGES) {
    it(`${ch.id}: solution passes every goal`, () => {
      const init = loadFixture(ch.fixture);
      const s = loadFixture(ch.fixture);
      const h = { commands: [] as { line: string; ok: boolean }[] };
      for (const cmd of ch.solution) {
        const r = run(s, cmd);
        h.commands.push({ line: cmd, ok: r.ok });
        expect(r.ok, `${cmd}\n${r.lines.map((l) => l.map((x) => x.t).join('')).join('\n')}`).toBe(true);
      }
      ch.goals.forEach((g, i) => expect(g.check(s, init, h), `goal ${i}: ${g.label.en}`).toBe(true));
    });
    it(`${ch.id}: starting state is not already solved`, () => {
      const init = loadFixture(ch.fixture);
      const s = loadFixture(ch.fixture);
      expect(ch.goals.every((g) => g.check(s, init, { commands: [] }))).toBe(false);
    });
    it(`${ch.id}: has translations`, () => {
      for (const l of [ch.title, ch.desc, ...ch.goals.map((g) => g.label), ...ch.hints]) {
        expect(l.en).toBeTruthy();
        expect(l['zh-cn']).toBeTruthy();
      }
    });
  }
});

function mdxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? mdxFiles(p) : p.endsWith('.mdx') ? [p] : [];
  });
}

describe('lesson demos run cleanly', () => {
  for (const file of mdxFiles('src/content/docs')) {
    const src = readFileSync(file, 'utf8');
    const demos = [...src.matchAll(/<Demo\b([\s\S]*?)\/>/g)];
    demos.forEach((m, k) => {
      const body = m[1];
      const fixture = /fixture="(\w+)"/.exec(body)?.[1] ?? 'empty';
      // Each step: its command, and whether it is marked `fails: true` (shows an error on purpose).
      const steps = [...body.matchAll(/cmd:\s*('(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)([\s\S]*?)(?=cmd:|$)/g)].map((x) => ({
        cmd: new Function(`return ${x[1]}`)() as string,
        fails: /\bfails:\s*true\b/.test(x[2]),
      }));
      const cmds = steps.map((x) => x.cmd);
      it(`${file} demo #${k + 1} (${fixture})`, () => {
        expect(cmds.length).toBeGreaterThan(0);
        const s = loadFixture(fixture);
        for (const { cmd, fails } of steps) {
          const r = run(s, cmd);
          expect(r.ok, `${cmd}${fails ? ' (expected to fail)' : ''}\n${r.lines.map((l) => l.map((x) => x.t).join('')).join('\n')}`).toBe(!fails);
        }
      });
    });
  }
});

describe('lesson ↔ challenge map', async () => {
  const { LESSON_CHALLENGES } = await import('../../src/challenges/lessons');
  it('every challenge is used on exactly the lesson pages that list it', () => {
    const all = Object.values(LESSON_CHALLENGES).flat();
    expect(new Set(all)).toEqual(new Set(CHALLENGES.map((c) => c.id)));
    for (const [lesson, ids] of Object.entries(LESSON_CHALLENGES)) {
      for (const dir of ['src/content/docs/lessons', 'src/content/docs/zh-cn/lessons']) {
        const src = readFileSync(join(dir, `${lesson}.mdx`), 'utf8');
        const used = [...src.matchAll(/<Challenge id="([\w-]+)"/g)].map((m) => m[1]);
        expect(used.sort(), `${dir}/${lesson}`).toEqual([...ids].sort());
      }
    }
  });
});
