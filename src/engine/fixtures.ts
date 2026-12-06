// Named starting states for lessons, demos and challenges. Every fixture is
// built by running real commands through the engine with a fixed seed, so
// IDs are reproducible.
import type { Tree } from './model';
import { Session } from './repo';
import { run } from './shell';

function sh(s: Session, ...lines: string[]): void {
  for (const l of lines) {
    const r = run(s, l);
    if (!r.ok) throw new Error(`fixture command failed: ${l}\n${r.lines.map((x) => x.map((y) => y.t).join('')).join('\n')}`);
  }
}

/** Reset the op log so the fixture's setup history doesn't show up / can't be undone. */
function seal(s: Session): Session {
  const view = s.view;
  const last = s.ops[s.ops.length - 1];
  s.ops = [{ ...last, description: 'initial state', args: '(tutorial setup)', prevLogical: null, view }];
  s.logicalHead = 0;
  s.redoStack = [];
  s.commitOp.clear();
  return s;
}

/** A teammate pushes a commit to origin (not visible locally until `jj git fetch`). */
export function teammatePush(s: Session, bookmark: string, description: string, files: Tree, author = 'alice@example.com'): void {
  if (!s.remote) throw new Error('no remote');
  const parent = s.remote.bookmarks[bookmark];
  const parentTree = parent ? s.get(parent).tree : {};
  const c = {
    commitId: s.ids.commitId(),
    changeId: s.ids.changeId(),
    parents: [parent ?? s.root.commitId],
    description,
    tree: { ...parentTree, ...files },
    author,
    timestamp: s.tick(),
    predecessors: [],
  };
  s.store.set(c.commitId, c);
  s.remote.bookmarks[bookmark] = c.commitId;
}

function linear(): Session {
  const s = new Session({ seed: 202 });
  sh(
    s,
    'echo "# Recipes" > README.md',
    'jj commit -m "Add README"',
    'echo "flour\\nsugar\\neggs" > cake.txt',
    'jj commit -m "Add cake recipe"',
    'echo "bread\\ncheese" > sandwich.txt',
    'jj commit -m "Add sandwich recipe"',
  );
  return seal(s);
}

export const FIXTURES: Record<string, () => Session> = {
  /** Brand-new repo: just root and an empty @. */
  empty: () => seal(new Session({ seed: 101 })),

  /** Three commits in a line, @ empty on top. */
  linear: () => linear(),

  /** A typo three commits back (lesson 4 challenge). */
  typo: () => {
    const s = new Session({ seed: 303 });
    sh(
      s,
      'echo "Helo, world!" > greeting.txt',
      'jj commit -m "Add greeting"',
      'echo "1 + 1 = 2" > math.txt',
      'jj commit -m "Add math notes"',
      'echo "Read greeting.txt first." > main.txt',
      'jj commit -m "Add main notes"',
    );
    return seal(s);
  },

  /** One commit mixing two unrelated changes (split challenge). */
  mixed: () => {
    const s = new Session({ seed: 404 });
    sh(
      s,
      'echo "# App" > README.md',
      'jj commit -m "Initial commit"',
      'echo "# App\\n\\nNow with docs!" > README.md',
      'echo "def login(user):\\n    return True" > auth.py',
      'jj describe -m "Add login and update docs"',
    );
    return seal(s);
  },

  /** A stack in the wrong order: C should come before B. */
  stack: () => {
    const s = new Session({ seed: 505 });
    sh(
      s,
      'echo "v1" > app.txt',
      'jj commit -m "A: base app"',
      'echo "feature b" > b.txt',
      'jj commit -m "B: feature b"',
      'echo "feature c" > c.txt',
      'jj commit -m "C: feature c"',
    );
    return seal(s);
  },

  /** Two diverging branches that touch the same line (conflicts). */
  diverged: () => {
    const s = new Session({ seed: 606 });
    sh(
      s,
      'echo "color = blue\\nsize = 10" > config.txt',
      'jj commit -m "Add config"',
      'echo "color = green\\nsize = 10" > config.txt',
      'jj commit -m "Use green"',
      `jj new 'subject("Add config")'`,
      'echo "color = red\\nsize = 10" > config.txt',
      'jj commit -m "Use red"',
      'echo "size = 10" > notes.txt',
      'jj commit -m "Add notes"',
    );
    return seal(s);
  },

  /** Two independent features branching off a base commit. */
  branches: () => {
    const s = new Session({ seed: 808 });
    sh(
      s,
      'echo "app v1" > app.txt',
      'jj commit -m "Base app"',
      'echo "dark mode" > theme.txt',
      'jj commit -m "Add dark mode"',
      `jj new 'subject("Base app")'`,
      'echo "search box" > search.txt',
      'jj commit -m "Add search"',
    );
    return seal(s);
  },

  /** A few bad operations to recover from (op log is NOT sealed after them). */
  oops: () => {
    const s = linear();
    sh(s, `jj abandon 'subject("Add cake recipe")'`, 'jj describe @- -m "oops"', 'jj new root()');
    return s;
  },

  /** Your feature is pushed, then a teammate pushes to main (you haven't fetched). */
  behind: () => {
    const s = new Session({ seed: 909, remote: true });
    teammatePush(s, 'main', 'Initial commit', { 'README.md': '# Shop\n' });
    sh(s, 'jj git fetch', 'jj bookmark track main@origin', 'jj new main');
    sh(s, 'echo "search()" > search.txt', 'jj commit -m "Add search"', 'jj bookmark create search -r @-', 'jj git push -b search');
    seal(s);
    teammatePush(s, 'main', 'Update README', { 'README.md': '# Shop\n\nNow open!\n' });
    return s;
  },

  /** A team repo for revset practice: trunk, a teammate's branch and your work. */
  team: () => {
    const s = new Session({ seed: 1010, remote: true });
    teammatePush(s, 'main', 'Initial commit', { 'README.md': '# Shop\n' });
    teammatePush(s, 'main', 'Add products', { 'products.txt': 'apple\n' });
    teammatePush(s, 'checkout', 'Add checkout', { 'checkout.txt': 'pay()\n' });
    sh(s, 'jj git fetch', 'jj bookmark track main@origin');
    sh(s, 'jj new main', 'echo "cart()" > cart.txt', 'jj commit -m "Add cart"', 'echo "# Shop\n\nWith a cart" > README.md', 'jj commit -m "Document cart"');
    sh(s, 'jj new main', 'echo "wip" > experiment.txt', 'jj describe -m "Try an experiment"', `jj new 'subject("Document cart")'`);
    return seal(s);
  },

  /** A pushed two-commit stack with review fixes for both commits sitting in @. */
  review: () => {
    const s = new Session({ seed: 1111, remote: true });
    teammatePush(s, 'main', 'Initial commit', { 'README.md': '# Calc\n' });
    sh(s, 'jj git fetch', 'jj bookmark track main@origin', 'jj new main');
    sh(s, 'echo "parse(input)" > parser.txt', 'jj commit -m "Add parser"', 'jj bookmark create parser -r @-');
    sh(s, 'echo "print(ast)" > printer.txt', 'jj commit -m "Add printer"', 'jj bookmark create printer -r @-');
    sh(s, 'jj git push -b parser -b printer');
    sh(s, 'echo "parse(input, strict=True)" > parser.txt', 'echo "pretty_print(ast)" > printer.txt', 'jj st');
    return seal(s);
  },

  /** A repo cloned from origin with `main` tracked. */
  /** Typos on both sides of the immutable boundary (lesson 4 challenge). */
  shared: () => {
    const s = new Session({ seed: 1212, remote: true });
    teammatePush(s, 'main', 'Initial commit', { 'README.md': '# Shop\n' });
    teammatePush(s, 'main', 'Add product list', { 'products.txt': 'apple\nbananna\ncherry\n' });
    sh(
      s,
      'jj git fetch',
      'jj bookmark track main@origin',
      'jj new main',
      'echo "apple 1.00\nbanana 0.50\ncherrry 3.00" > prices.txt',
      'jj commit -m "Add prices"',
    );
    return seal(s);
  },
  remote: () => {
    const s = new Session({ seed: 707, remote: true });
    teammatePush(s, 'main', 'Initial commit', { 'README.md': '# Shop\n' });
    teammatePush(s, 'main', 'Add product list', { 'products.txt': 'apple\nbanana\n' });
    sh(s, 'jj git fetch', 'jj bookmark track main@origin', 'jj new main');
    return seal(s);
  },
};

export type FixtureName = string;

export function loadFixture(name: FixtureName): Session {
  const f = FIXTURES[name];
  if (!f) throw new Error(`unknown fixture ${name}`);
  return f();
}

export { teammatePush as _teammatePush };
