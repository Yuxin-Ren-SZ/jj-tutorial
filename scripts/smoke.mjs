// End-to-end smoke test against a running site (default: astro preview).
//   pnpm build && pnpm preview &   then   pnpm test:e2e [baseUrl]
import { chromium } from 'playwright';

const base = (process.argv[2] ?? 'http://localhost:4321/').replace(/\/?$/, '/');
const pages = ['', 'sandbox/', 'git-cheat-sheet/', ...['01-mental-model', '02-getting-started', '03-change-ids', '04-editing-history', '05-branches-and-rebase', '06-bookmarks-and-remotes', '07-conflicts', '08-undo', '09-revsets', '10-workflows'].map((l) => `lessons/${l}/`)];
const browser = await chromium.launch();
let failures = 0;
const fail = (msg) => {
  console.error('✗ ' + msg);
  failures++;
};

for (const locale of ['', 'zh-cn/']) {
  for (const p of pages) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const url = base + locale + p;
    const res = await page.goto(url, { waitUntil: 'networkidle' });
    if (!res || !res.ok()) fail(`${url} → HTTP ${res?.status()}`);
    // Hydrate every island by scrolling through the page.
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 600) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 60));
      }
    });
    await page.waitForTimeout(300);
    if (errors.length) fail(`${url}: ${errors.join('; ')}`);
    await page.close();
  }
}

// Interact with a playground.
{
  const page = await browser.newPage();
  await page.goto(base + 'lessons/01-mental-model/', { waitUntil: 'networkidle' });
  const pg = page.locator('.pg').first();
  await pg.scrollIntoViewIfNeeded();
  await page.locator('astro-island:not([ssr]) .pg').first().waitFor();
  const before = await pg.locator('.cg-row').count();
  const input = pg.locator('.term-in input');
  await input.fill('jj new -m "smoke test"');
  await input.press('Enter');
  await page.waitForTimeout(400);
  const after = await pg.locator('.cg-row:not(.ghost)').count();
  if (after !== before + 1) fail(`playground: expected ${before + 1} commits after jj new, got ${after}`);
  if (!(await pg.locator('.cg-desc', { hasText: 'smoke test' }).count())) fail('playground: new commit not shown in graph');
  await page.close();
}

// Solve a challenge with "Replay solution".
{
  const page = await browser.newPage();
  await page.goto(base + 'zh-cn/lessons/05-branches-and-rebase/', { waitUntil: 'networkidle' });
  const ch = page.locator('.ch').first();
  await ch.scrollIntoViewIfNeeded();
  await page.locator('astro-island:not([ssr]) .ch').first().waitFor();
  await ch.getByRole('button', { name: '查看答案' }).click();
  await ch.getByRole('button', { name: /回放答案/ }).click();
  await ch.locator('.ch-solved').waitFor({ timeout: 8000 }).catch(() => fail('challenge: not solved by replaying the solution'));
  await page.close();
}

await browser.close();
if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log(`✓ smoke test passed (${pages.length * 2} pages, playground, challenge)`);
