import { Session, run, Formatter } from '../../src/engine/index';

export function sh(s: Session, ...lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const r = run(s, l);
    const text = r.lines.map((x) => x.map((y) => y.t).join(''));
    if (!r.ok) throw new Error(`command failed: ${l}\n${text.join('\n')}`);
    out.push(...text);
  }
  return out;
}

export function fail(s: Session, line: string): string {
  const r = run(s, line);
  if (r.ok) throw new Error(`expected failure: ${line}`);
  return r.lines.map((x) => x.map((y) => y.t).join('')).join('\n');
}

/** Graph structure as "desc <- parentDesc" lines, independent of IDs. */
export function shape(s: Session): string[] {
  const vis = s.visible();
  const name = (id: string) => {
    const c = s.get(id);
    if (!c.parents.length) return 'root';
    return (c.description || '(none)') + (id === s.view.wc ? '@' : '');
  };
  return vis
    .filter((c) => c.parents.length)
    .map((c) => `${name(c.commitId)} <- ${c.parents.map(name).join(', ')}`)
    .sort();
}

export function logText(s: Session, revset = 'all()'): string {
  return sh(s, `jj log -r '${revset}'`).join('\n');
}

export { Session, Formatter };
