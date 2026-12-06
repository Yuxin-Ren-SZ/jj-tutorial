// Fails if a UI string, an explanation, or a lesson page is missing in any locale.
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { EXPLAIN, LOCALES, UI } from '../src/i18n/ui.ts';

let failed = false;
const fail = (msg: string) => {
  console.error('✗ ' + msg);
  failed = true;
};

for (const [name, dict] of [['UI', UI], ['EXPLAIN', EXPLAIN]] as const) {
  const keys = new Set(LOCALES.flatMap((l) => Object.keys(dict[l])));
  for (const l of LOCALES) for (const k of keys) if (!dict[l][k]) fail(`${name}[${l}] is missing "${k}"`);
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}
const root = 'src/content/docs';
const all = files(root).map((f) => relative(root, f));
const en = all.filter((f) => !LOCALES.some((l) => l !== 'en' && f.startsWith(l + '/')));
for (const l of LOCALES.filter((x) => x !== 'en')) {
  for (const f of en) if (!all.includes(`${l}/${f}`)) fail(`page missing in ${l}: ${f}`);
  for (const f of all.filter((x) => x.startsWith(l + '/'))) if (!en.includes(f.slice(l.length + 1))) fail(`page only in ${l}: ${f}`);
}

if (failed) process.exit(1);
console.log(`✓ i18n complete for ${LOCALES.join(', ')} (${en.length} pages)`);
