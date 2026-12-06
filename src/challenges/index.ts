// Challenge definitions. Goals check the *structure* of the repo (subjects,
// parents, files), never exact IDs, so any valid sequence of commands passes.
import type { FixtureName } from '../engine/fixtures';
import type { Commit } from '../engine/model';
import { ROOT_COMMIT_ID } from '../engine/ids';
import type { Session } from '../engine/repo';
import { diffTrees, fileText } from '../engine/tree';
import type { Locale } from '../i18n/ui';
import { evalRevset } from '../engine/revset';
import { tokenize } from '../engine/shell';

export type L = Record<Locale, string>;

/** Commands the learner ran in this attempt (most recent last). */
export interface History {
  commands: { line: string; ok: boolean }[];
}

export interface Goal {
  label: L;
  check: (s: Session, initial: Session, h: History) => boolean;
}

export interface ChallengeDef {
  id: string;
  fixture: FixtureName;
  title: L;
  desc: L;
  goals: Goal[];
  hints: L[];
  solution: string[];
  par?: number;
  suggestions?: string[];
  revsetBox?: boolean;
}

// ---------------------------------------------------------------------------
// Goal helpers
// ---------------------------------------------------------------------------

export const subjectOf = (c: Commit) => c.description.split('\n')[0];

export function commits(s: Session): Commit[] {
  return s.visible().filter((c) => c.commitId !== ROOT_COMMIT_ID);
}

export function bySubject(s: Session, subject: string): Commit[] {
  return commits(s).filter((c) => subjectOf(c) === subject);
}

export function one(s: Session, subject: string): Commit | null {
  const m = bySubject(s, subject);
  return m.length === 1 ? m[0] : null;
}

export function changedFiles(s: Session, c: Commit): string[] {
  return diffTrees(s.parentTree(c.parents), c.tree).map((f) => f.path);
}

/** Subjects form a parent→child chain in this order (oldest first). */
export function chain(s: Session, subjects: string[]): boolean {
  const cs = subjects.map((x) => one(s, x));
  if (cs.some((c) => !c)) return false;
  for (let i = 1; i < cs.length; i++) if (!cs[i]!.parents.includes(cs[i - 1]!.commitId)) return false;
  return true;
}

export function parentIs(s: Session, child: string, parent: string): boolean {
  const c = one(s, child);
  const p = one(s, parent);
  return !!c && !!p && c.parents.includes(p.commitId);
}

export function wc(s: Session): Commit {
  return s.get(s.view.wc);
}

export function wcIsEmptyOn(s: Session, subject: string): boolean {
  const w = wc(s);
  const p = one(s, subject);
  return !!p && s.isEmpty(w) && !w.description && w.parents.length === 1 && w.parents[0] === p.commitId;
}

export function fileContains(s: Session, c: Commit | null, path: string, text: string): boolean {
  if (!c) return false;
  const v = c.tree[path];
  return v !== undefined && (fileText(v) ?? '').includes(text);
}

export function noConflicts(s: Session): boolean {
  return commits(s).every((c) => !s.isConflicted(c));
}


/** The learner ran `jj log -r <revset>` whose result equals `expected`'s. */
export function ranLogMatching(s: Session, h: History, expected: string): boolean {
  const want = evalRevset(s, expected);
  return h.commands.some((c) => {
    if (!c.ok) return false;
    let argv: string[];
    try {
      argv = tokenize(c.line.trim());
    } catch {
      return false;
    }
    if (argv[0] !== 'jj' || argv[1] !== 'log') return false;
    const i = argv.findIndex((a) => a === '-r' || a === '--revisions' || a.startsWith('-r'));
    if (i < 0) return false;
    const rev = argv[i] === '-r' || argv[i] === '--revisions' ? argv[i + 1] : argv[i].slice(2);
    if (!rev) return false;
    try {
      const got = evalRevset(s, rev);
      return got.size === want.size && [...got].every((x) => want.has(x));
    } catch {
      return false;
    }
  });
}

export function remoteTarget(s: Session, name: string): Commit | null {
  const id = s.remote?.bookmarks[name];
  return id ? s.get(id) : null;
}

const L = (en: string, zh: string): L => ({ en, 'zh-cn': zh });

// ---------------------------------------------------------------------------
// Challenges
// ---------------------------------------------------------------------------

export const CHALLENGES: ChallengeDef[] = [
  {
    id: 'first-commits',
    fixture: 'empty',
    title: L('Your first three commits', '你的前三个提交'),
    desc: L(
      'Starting from an empty repo, build a line of three commits. Each one should change at least one file and have a description. Finish with an empty working-copy commit on top, ready for the next piece of work.',
      '从一个空仓库开始，创建一条由三个提交组成的线。每个提交都要修改至少一个文件并带有描述。最后在顶部留下一个空的工作副本提交，为下一项工作做好准备。',
    ),
    goals: [
      {
        label: L('At least 3 commits that change files and have a description', '至少 3 个修改了文件并带有描述的提交'),
        check: (s) => commits(s).filter((c) => c.description && !s.isEmpty(c)).length >= 3,
      },
      {
        label: L('They form a single line (no branches)', '它们形成一条直线（没有分支）'),
        check: (s) => {
          const cs = commits(s);
          return cs.length >= 3 && cs.every((c) => c.parents.length === 1) && cs.every((c) => cs.filter((d) => d.parents.includes(c.commitId)).length <= 1);
        },
      },
      {
        label: L('@ is an empty change on top', '@ 是顶部的一个空 change'),
        check: (s) => {
          const w = wc(s);
          return s.isEmpty(w) && !w.description && w.parents[0] !== ROOT_COMMIT_ID && commits(s).every((c) => !c.parents.includes(w.commitId));
        },
      },
    ],
    hints: [
      L('Create a file with `echo "hello" > hello.txt`. jj records it in @ automatically.', '用 `echo "hello" > hello.txt` 创建一个文件，jj 会自动把它记录到 @ 中。'),
      L('`jj commit -m "message"` describes @ and starts a new empty change on top.', '`jj commit -m "描述"` 会给 @ 添加描述并在其上创建一个新的空 change。'),
    ],
    solution: [
      'echo "hello" > hello.txt',
      'jj commit -m "Add hello"',
      'echo "world" > world.txt',
      'jj commit -m "Add world"',
      'echo "# Notes" > README.md',
      'jj commit -m "Add README"',
    ],
    par: 3,
    suggestions: ['echo "hello" > hello.txt', 'jj st', 'jj commit -m "Add hello"', 'jj log'],
  },
  {
    id: 'describe-by-id',
    fixture: 'linear',
    title: L('Describe an older change', '修改较早的 change 的描述'),
    desc: L(
      'The cake recipe commit needs a better description. Change it to exactly `Add chocolate cake recipe` without moving @. Use its change ID: click it in the graph to insert it into your command.',
      '蛋糕菜谱那个提交需要更好的描述。在不移动 @ 的情况下，把它改成 `Add chocolate cake recipe`。使用它的 change ID：在提交图中点击它即可插入到命令里。',
    ),
    goals: [
      {
        label: L('The commit that added cake.txt is described “Add chocolate cake recipe”', '添加 cake.txt 的提交描述为 “Add chocolate cake recipe”'),
        check: (s) => commits(s).some((c) => changedFiles(s, c).includes('cake.txt') && subjectOf(c) === 'Add chocolate cake recipe'),
      },
      {
        label: L('It kept its change ID', '它的 change ID 保持不变'),
        check: (s, init) => {
          const before = commits(init).find((c) => changedFiles(init, c).includes('cake.txt'))!;
          return commits(s).some((c) => c.changeId === before.changeId && subjectOf(c) === 'Add chocolate cake recipe');
        },
      },
      {
        label: L('@ is still the same empty change', '@ 仍然是同一个空 change'),
        check: (s, init) => wc(s).changeId === wc(init).changeId && s.isEmpty(wc(s)),
      },
    ],
    hints: [
      L('`jj describe` takes a revision: `jj describe <change-id> -m "..."`.', '`jj describe` 可以接收一个修订：`jj describe <change-id> -m "..."`。'),
      L('You only need the short, highlighted prefix of the change ID.', '只需要 change ID 中高亮的短前缀即可。'),
    ],
    solution: [`jj describe 'subject("Add cake recipe")' -m "Add chocolate cake recipe"`],
    par: 1,
    suggestions: ['jj log', 'jj describe '],
  },
  {
    id: 'fix-typo',
    fixture: 'typo',
    title: L('Fix a typo three commits back', '修复三个提交之前的拼写错误'),
    desc: L(
      'The “Add greeting” commit wrote `Helo, world!` to greeting.txt. Fix it to `Hello, world!` in that commit itself (not in a new commit on top), then get back to an empty @ on top of the stack.',
      '“Add greeting” 提交在 greeting.txt 中写了 `Helo, world!`。请在那个提交本身里（而不是在顶部的新提交中）把它改成 `Hello, world!`，然后回到栈顶的空 @。',
    ),
    goals: [
      {
        label: L('“Add greeting” contains `Hello, world!`', '“Add greeting” 包含 `Hello, world!`'),
        check: (s) => fileContains(s, one(s, 'Add greeting'), 'greeting.txt', 'Hello, world!'),
      },
      {
        label: L('Still exactly three described commits in a line', '仍然恰好是三个排成一线的已描述提交'),
        check: (s) => commits(s).filter((c) => c.description).length === 3 && chain(s, ['Add greeting', 'Add math notes', 'Add main notes']),
      },
      {
        label: L('@ is empty, on top of “Add main notes”', '@ 为空，位于 “Add main notes” 之上'),
        check: (s) => wcIsEmptyOn(s, 'Add main notes'),
      },
    ],
    hints: [
      L('Option A: `jj edit <change>` makes that commit the working copy; edit the file there.', '方法 A：`jj edit <change>` 让该提交成为工作副本，然后直接修改文件。'),
      L('Option B: `jj new <change>`, fix the file, then `jj squash` it into the parent.', '方法 B：`jj new <change>`，修改文件，再用 `jj squash` 把改动压入父提交。'),
      L('Descendants are rebased automatically. Finish with `jj new <top commit>`.', '后代提交会被自动变基。最后用 `jj new <顶部提交>` 回到栈顶。'),
    ],
    solution: [`jj new 'subject("Add greeting")'`, 'echo "Hello, world!" > greeting.txt', 'jj squash', `jj new 'subject("Add main notes")'`],
    par: 4,
    suggestions: ['jj log', 'cat greeting.txt', 'jj edit '],
  },
  {
    id: 'split-mixed',
    fixture: 'mixed',
    title: L('Split a mixed commit', '拆分混杂的提交'),
    desc: L(
      'The working-copy commit mixes two unrelated changes: a new login feature (auth.py) and a docs update (README.md). Split it into two focused commits, each with its own description.',
      '工作副本提交混合了两个不相关的改动：新的登录功能（auth.py）和文档更新（README.md）。把它拆分成两个专注的提交，每个都有自己的描述。',
    ),
    goals: [
      {
        label: L('One commit changes only auth.py', '有一个提交只修改 auth.py'),
        check: (s) => commits(s).some((c) => changedFiles(s, c).join() === 'auth.py'),
      },
      {
        label: L('One commit changes only README.md (on top of the initial commit)', '有一个提交只修改 README.md（在初始提交之上）'),
        check: (s) => commits(s).some((c) => changedFiles(s, c).join() === 'README.md' && subjectOf(c) !== 'Initial commit'),
      },
      {
        label: L('Both have descriptions, and they are different', '两者都有描述，并且描述不同'),
        check: (s) => {
          const a = commits(s).find((c) => changedFiles(s, c).join() === 'auth.py');
          const b = commits(s).find((c) => changedFiles(s, c).join() === 'README.md' && subjectOf(c) !== 'Initial commit');
          return !!a && !!b && !!a.description && !!b.description && subjectOf(a) !== subjectOf(b);
        },
      },
    ],
    hints: [
      L('`jj split <files>` puts the given files in the first commit and the rest in the second.', '`jj split <文件>` 把指定文件放入第一个提交，其余放入第二个。'),
      L('Use `-m` to describe the first commit, then `jj describe` the second.', '用 `-m` 描述第一个提交，再用 `jj describe` 描述第二个。'),
    ],
    solution: ['jj split -m "Add login" auth.py', 'jj describe -m "Update docs"'],
    par: 2,
    suggestions: ['jj st', 'jj diff', 'jj split -m "Add login" auth.py'],
  },
  {
    id: 'mutable-boundary',
    fixture: 'shared',
    title: L('Fix what’s yours, build on what’s shared', '修复自己的，基于共享的继续'),
    desc: L(
      'There are two typos. `bananna` is in products.txt, inside “Add product list”, which is already on `main@origin` and therefore immutable (◆). `cherrry` is in prices.txt, inside your own unpushed commit “Add prices” (○). Fix `cherrry` inside “Add prices” itself. The shared commit can’t be rewritten, so fix `bananna` in a new, described commit on top of `main` instead.',
      '这里有两处拼写错误。`bananna` 位于 products.txt，在 “Add product list” 中，它已经在 `main@origin` 上，因此是不可变的（◆）。`cherrry` 位于 prices.txt，在你自己尚未推送的提交 “Add prices” 中（○）。请在 “Add prices” 本身里修复 `cherrry`。共享的提交无法重写，所以请在 `main` 之上新建一个带描述的提交来修复 `bananna`。',
    ),
    goals: [
      {
        label: L('“Add prices” itself now says `cherry`', '“Add prices” 本身现在写的是 `cherry`'),
        check: (s) =>
          fileContains(s, one(s, 'Add prices'), 'prices.txt', 'cherry 3.00') &&
          commits(s).filter((c) => changedFiles(s, c).includes('prices.txt')).length === 1,
      },
      {
        label: L('A new described commit fixes `bananna` → `banana`', '一个新的带描述的提交把 `bananna` 改成 `banana`'),
        check: (s) =>
          commits(s).some((c) => {
            const subj = subjectOf(c);
            if (!subj || subj === 'Add prices' || subj === 'Add product list') return false;
            if (!changedFiles(s, c).includes('products.txt')) return false;
            return fileContains(s, c, 'products.txt', 'banana\n') && !fileContains(s, c, 'products.txt', 'bananna');
          }),
      },
      {
        label: L('The shared commit “Add product list” is untouched', '共享的提交 “Add product list” 保持不变'),
        check: (s, initial) => {
          const before = one(initial, 'Add product list');
          const now = one(s, 'Add product list');
          return !!before && !!now && before.commitId === now.commitId;
        },
      },
    ],
    hints: [
      L('Try `jj describe main -m "…"` first, just to see what jj says about immutable commits.', '可以先试试 `jj describe main -m "…"`，看看 jj 对不可变提交会说什么。'),
      L('For the shared typo: `jj new main -m "Fix typo in product list"`, then fix products.txt.', '对于共享提交中的错误：`jj new main -m "Fix typo in product list"`，然后修改 products.txt。'),
      L('For your own commit: `jj new <Add prices>`, fix prices.txt, then `jj squash` (or use `jj edit`).', '对于你自己的提交：`jj new <Add prices>`，修改 prices.txt，再 `jj squash`（或者使用 `jj edit`）。'),
    ],
    solution: [
      'jj new main -m "Fix typo in product list"',
      'echo "apple\\nbanana\\ncherry" > products.txt',
      `jj new 'subject("Add prices")'`,
      'echo "apple 1.00\\nbanana 0.50\\ncherry 3.00" > prices.txt',
      'jj squash',
    ],
    par: 5,
    suggestions: ['jj log', 'cat products.txt', 'cat prices.txt', 'jj describe main -m "Fix typo"'],
  },
  {
    id: 'reorder-stack',
    fixture: 'stack',
    title: L('Reorder a stack', '调整提交栈的顺序'),
    desc: L(
      'Feature C turned out to be needed *before* feature B. Reorder the stack so it reads A → C → B, without changing any commit’s content.',
      '结果发现功能 C 需要在功能 B *之前*。调整提交栈的顺序，使它变成 A → C → B，并且不改变任何提交的内容。',
    ),
    goals: [
      { label: L('C comes right after A', 'C 紧跟在 A 之后'), check: (s) => parentIs(s, 'C: feature c', 'A: base app') },
      { label: L('B comes right after C', 'B 紧跟在 C 之后'), check: (s) => parentIs(s, 'B: feature b', 'C: feature c') },
      {
        label: L('B still only adds b.txt, C still only adds c.txt', 'B 仍然只添加 b.txt，C 仍然只添加 c.txt'),
        check: (s) => {
          const b = one(s, 'B: feature b');
          const c = one(s, 'C: feature c');
          return !!b && !!c && changedFiles(s, b).join() === 'b.txt' && changedFiles(s, c).join() === 'c.txt';
        },
      },
    ],
    hints: [
      L('`jj rebase -r <rev>` moves a single commit; its children stay behind.', '`jj rebase -r <rev>` 只移动单个提交，它的子提交留在原处。'),
      L('`-B` / `--insert-before` puts the commit right before another one.', '`-B` / `--insert-before` 把提交放到另一个提交之前。'),
    ],
    solution: [`jj rebase -r 'subject("C: feature c")' -B 'subject("B: feature b")'`],
    par: 1,
    suggestions: ['jj log', 'jj rebase -r '],
  },
  {
    id: 'merge-features',
    fixture: 'branches',
    title: L('Combine two features', '合并两个功能'),
    desc: L(
      'You have two independent features on top of “Base app”. Create a merge commit described `Release 1.0` that has both features as parents, then stack an empty @ on top of it.',
      '“Base app” 之上有两个独立的功能。创建一个描述为 `Release 1.0` 的合并提交，以这两个功能为父提交，然后在它之上放一个空的 @。',
    ),
    goals: [
      {
        label: L('“Release 1.0” has both features as parents', '“Release 1.0” 以两个功能为父提交'),
        check: (s) => {
          const m = one(s, 'Release 1.0');
          const a = one(s, 'Add dark mode');
          const b = one(s, 'Add search');
          return !!m && !!a && !!b && m.parents.length === 2 && m.parents.includes(a.commitId) && m.parents.includes(b.commitId);
        },
      },
      { label: L('@ is empty, on top of “Release 1.0”', '@ 为空，位于 “Release 1.0” 之上'), check: (s) => wcIsEmptyOn(s, 'Release 1.0') },
    ],
    hints: [
      L('`jj new A B` creates a change with *two* parents: a merge.', '`jj new A B` 会创建一个有*两个*父提交的 change，也就是合并。'),
      L('Add `-m "Release 1.0"`, then `jj new` once more.', '加上 `-m "Release 1.0"`，然后再运行一次 `jj new`。'),
    ],
    solution: [`jj new 'subject("Add dark mode")' 'subject("Add search")' -m "Release 1.0"`, 'jj new'],
    par: 2,
    suggestions: ['jj log', 'jj new '],
  },
  {
    id: 'publish-feature',
    fixture: 'remote',
    title: L('Publish, polish, publish again', '发布、打磨、再次发布'),
    desc: L(
      'Add a file `cart.txt` in a commit described `Add cart`, put a bookmark named `cart` on it and push it to origin. Then reword the commit to `Add shopping cart` and push again.',
      '在描述为 `Add cart` 的提交中添加文件 `cart.txt`，在它上面放一个名为 `cart` 的书签，并推送到 origin。然后把提交描述改为 `Add shopping cart`，再推送一次。',
    ),
    goals: [
      {
        label: L('origin has a `cart` bookmark on a commit that adds cart.txt', 'origin 上有一个 `cart` 书签，指向添加 cart.txt 的提交'),
        check: (s) => {
          const c = remoteTarget(s, 'cart');
          return !!c && changedFiles(s, c).includes('cart.txt');
        },
      },
      {
        label: L('On origin, that commit is described “Add shopping cart”', '在 origin 上，该提交的描述是 “Add shopping cart”'),
        check: (s) => subjectOf(remoteTarget(s, 'cart') ?? ({ description: '' } as Commit)) === 'Add shopping cart',
      },
      {
        label: L('Its parent is `main`', '它的父提交是 `main`'),
        check: (s) => {
          const c = remoteTarget(s, 'cart');
          return !!c && c.parents.includes(s.view.bookmarks.main);
        },
      },
      {
        label: L('Local `cart` and `cart@origin` are in sync', '本地 `cart` 与 `cart@origin` 同步'),
        check: (s) => !!s.view.bookmarks.cart && s.view.bookmarks.cart === s.view.remoteBookmarks['cart@origin'],
      },
    ],
    hints: [
      L('`jj bookmark create cart -r @-` names the commit you just made.', '`jj bookmark create cart -r @-` 给你刚创建的提交命名。'),
      L('The first push of a new bookmark needs `jj git push -b cart`.', '新书签的第一次推送需要 `jj git push -b cart`。'),
      L('After `jj describe cart -m …`, the bookmark follows the rewrite. Plain `jj git push` pushes tracked bookmarks that changed.', '执行 `jj describe cart -m …` 后，书签会跟随重写。直接运行 `jj git push` 会推送有变化的已跟踪书签。'),
    ],
    solution: [
      'echo "cart" > cart.txt',
      'jj commit -m "Add cart"',
      'jj bookmark create cart -r @-',
      'jj git push -b cart',
      'jj describe cart -m "Add shopping cart"',
      'jj git push',
    ],
    par: 5,
    suggestions: ['jj log', 'jj bookmark list', 'jj git push -b cart'],
  },
  {
    id: 'catch-up',
    fixture: 'behind',
    title: L('Catch up with your team', '跟上团队的进度'),
    desc: L(
      'You pushed your `search` bookmark, but a teammate has since pushed to `main`. Fetch, rebase your work onto the new `main`, and push `search` again.',
      '你推送了 `search` 书签，但之后队友向 `main` 推送了新提交。拉取（fetch）、把你的工作变基到新的 `main` 上，再次推送 `search`。',
    ),
    goals: [
      {
        label: L('You fetched the teammate’s “Update README”', '你拉取了队友的 “Update README”'),
        check: (s) => s.view.remoteBookmarks['main@origin'] === s.remote?.bookmarks.main,
      },
      {
        label: L('“Add search” sits on top of “Update README”', '“Add search” 位于 “Update README” 之上'),
        check: (s) => parentIs(s, 'Add search', 'Update README'),
      },
      {
        label: L('origin’s `search` points at the rebased commit', 'origin 的 `search` 指向变基后的提交'),
        check: (s) => {
          const c = remoteTarget(s, 'search');
          const u = one(s, 'Update README');
          return !!c && !!u && c.parents.includes(u.commitId);
        },
      },
    ],
    hints: [
      L('`jj git fetch` updates `main@origin` (and `main`, since it is tracked).', '`jj git fetch` 会更新 `main@origin`（以及 `main`，因为它被跟踪）。'),
      L('`jj rebase -b @ -o main` moves your whole branch onto main.', '`jj rebase -b @ -o main` 把你的整个分支移到 main 上。'),
      L('Then `jj git push`.', '然后运行 `jj git push`。'),
    ],
    solution: ['jj git fetch', 'jj rebase -b @ -o main', 'jj git push'],
    par: 3,
    suggestions: ['jj log', 'jj git fetch', 'jj bookmark list'],
  },
  {
    id: 'resolve-conflict',
    fixture: 'diverged',
    title: L('Rebase and resolve a conflict', '变基并解决冲突'),
    desc: L(
      '“Use green” and “Use red” both changed the color in config.txt. Rebase “Use red” (and “Add notes” on top of it) onto “Use green”. The two changes will conflict, so resolve the conflict by setting `color = purple`.',
      '“Use green” 和 “Use red” 都修改了 config.txt 中的颜色。把 “Use red”（以及它之上的 “Add notes”）变基到 “Use green” 上。这两个改动会冲突，请把颜色设置为 `color = purple` 来解决冲突。',
    ),
    goals: [
      {
        label: L('History is linear: Add config → Use green → Use red → Add notes', '历史是一条线：Add config → Use green → Use red → Add notes'),
        check: (s) => chain(s, ['Add config', 'Use green', 'Use red', 'Add notes']),
      },
      {
        label: L('“Use red” now sets `color = purple`', '“Use red” 现在设置 `color = purple`'),
        check: (s) => fileContains(s, one(s, 'Use red'), 'config.txt', 'color = purple'),
      },
      { label: L('No commit has conflicts', '没有任何提交存在冲突'), check: (s) => noConflicts(s) },
    ],
    hints: [
      L('`jj rebase -s <Use red> -o <Use green>` moves the commit and its descendants.', '`jj rebase -s <Use red> -o <Use green>` 移动该提交及其后代。'),
      L('Start a change on top of the conflicted commit with `jj new`, fix config.txt there…', '用 `jj new` 在冲突提交之上开始一个 change，在那里修改 config.txt……'),
      L('…then `jj squash` the resolution into the conflicted commit. Descendants update automatically.', '……然后用 `jj squash` 把解决结果压入冲突的提交，后代会自动更新。'),
    ],
    solution: [
      `jj rebase -s 'subject("Use red")' -o 'subject("Use green")'`,
      `jj new 'subject("Use red")'`,
      'echo "color = purple\\nsize = 10" > config.txt',
      'jj squash',
    ],
    par: 3,
    suggestions: ['jj log', 'jj rebase -s ', 'cat config.txt', 'jj resolve --list'],
  },
  {
    id: 'undo-mistakes',
    fixture: 'oops',
    title: L('Undo a string of mistakes', '撤销一连串错误'),
    desc: L(
      'Someone (not you, surely) abandoned the cake recipe, reworded the sandwich commit to “oops”, and moved @ to the root. Get the repository back to how it was, with all three recipes in a line.',
      '有人（肯定不是你）放弃了蛋糕菜谱，把三明治提交的描述改成了 “oops”，还把 @ 移到了根提交。把仓库恢复原状，让三个菜谱提交重新排成一条线。',
    ),
    goals: [
      {
        label: L('README → cake → sandwich are back in a line', 'README → 蛋糕 → 三明治重新排成一条线'),
        check: (s) => chain(s, ['Add README', 'Add cake recipe', 'Add sandwich recipe']),
      },
      { label: L('No commit is described “oops”', '没有描述为 “oops” 的提交'), check: (s) => bySubject(s, 'oops').length === 0 },
      { label: L('@ is empty, on top of the sandwich recipe', '@ 为空，位于三明治菜谱之上'), check: (s) => wcIsEmptyOn(s, 'Add sandwich recipe') },
    ],
    hints: [
      L('`jj op log` shows every operation that happened.', '`jj op log` 显示发生过的每一个操作。'),
      L('`jj undo` reverses the last operation. Run it repeatedly to go further back.', '`jj undo` 撤销最近的操作，重复运行可以继续后退。'),
      L('Or jump straight to an operation with `jj op restore <id>`.', '或者用 `jj op restore <id>` 直接跳到某个操作。'),
    ],
    solution: ['jj undo', 'jj undo', 'jj undo'],
    par: 1,
    suggestions: ['jj op log', 'jj undo', 'jj op restore '],
  },
  {
    id: 'revset-queries',
    fixture: 'team',
    title: L('Ask the repo questions', '向仓库提问'),
    desc: L(
      'Use `jj log -r <revset>` to answer each question. Each goal is checked against the commits your revset selects. Try ideas in the highlighter box above the graph first.',
      '用 `jj log -r <revset>` 回答每个问题。每个目标会根据你的 revset 选中的提交进行检查。可以先在提交图上方的高亮框里试验。',
    ),
    goals: [
      {
        label: L('Show exactly *your* commits that are still mutable', '只显示*你的*、仍然可变的提交'),
        check: (s, _i, h) => ranLogMatching(s, h, 'mine() & mutable()'),
      },
      {
        label: L('Show exactly the commits that changed README.md', '只显示修改过 README.md 的提交'),
        check: (s, _i, h) => ranLogMatching(s, h, 'files("README.md")'),
      },
      {
        label: L('Show exactly the commits between `main` and @ (excluding main, including @)', '只显示 `main` 与 @ 之间的提交（不含 main，包含 @）'),
        check: (s, _i, h) => ranLogMatching(s, h, 'main..@'),
      },
    ],
    hints: [
      L('`mine()` = authored by you; `mutable()` = not protected. Combine with `&`.', '`mine()` = 你创作的；`mutable()` = 未受保护的。用 `&` 组合。'),
      L('`files("README.md")` selects commits that touch a path.', '`files("README.md")` 选择修改过某个路径的提交。'),
      L('`x..y` = ancestors of y that are not ancestors of x.', '`x..y` = y 的祖先中不是 x 的祖先的那些。'),
    ],
    solution: ['jj log -r "mine() & mutable()"', `jj log -r 'files("README.md")'`, 'jj log -r main..@'],
    par: 3,
    revsetBox: true,
    suggestions: ['jj log -r "all()"', 'jj log -r "mine()"', 'jj log -r "main.."'],
  },
  {
    id: 'absorb-review',
    fixture: 'review',
    title: L('Final challenge: address review feedback', '最终挑战：处理评审意见'),
    desc: L(
      'Your stack “Add parser” → “Add printer” is up for review as two bookmarks. You’ve already made the requested fixes to *both* files in @. Move each fix into the commit it belongs to, then update both pull requests.',
      '你的提交栈 “Add parser” → “Add printer” 正以两个书签的形式接受评审。你已经在 @ 中对*两个*文件都做了要求的修改。把每处修改移入它所属的提交，然后更新两个 PR。',
    ),
    goals: [
      {
        label: L('“Add parser” contains the `strict=True` fix', '“Add parser” 包含 `strict=True` 修改'),
        check: (s) => fileContains(s, one(s, 'Add parser'), 'parser.txt', 'strict=True'),
      },
      {
        label: L('“Add printer” contains the `pretty_print` fix', '“Add printer” 包含 `pretty_print` 修改'),
        check: (s) => fileContains(s, one(s, 'Add printer'), 'printer.txt', 'pretty_print'),
      },
      {
        label: L('Each commit still only touches its own file, and @ is empty', '每个提交仍只修改自己的文件，并且 @ 为空'),
        check: (s) => {
          const p = one(s, 'Add parser');
          const q = one(s, 'Add printer');
          return !!p && !!q && changedFiles(s, p).join() === 'parser.txt' && changedFiles(s, q).join() === 'printer.txt' && s.isEmpty(wc(s));
        },
      },
      {
        label: L('Both bookmarks are pushed and in sync with origin', '两个书签都已推送，并与 origin 同步'),
        check: (s) =>
          ['parser', 'printer'].every((b) => !!s.view.bookmarks[b] && s.view.bookmarks[b] === s.remote?.bookmarks[b]) &&
          fileContains(s, remoteTarget(s, 'printer'), 'printer.txt', 'pretty_print'),
      },
    ],
    hints: [
      L('`jj absorb` moves each change in @ into the nearest ancestor that touched the same file.', '`jj absorb` 会把 @ 中的每处改动移入最近一个修改过同一文件的祖先提交。'),
      L('Or do it by hand: `jj squash --into <commit> <file>` for each file.', '也可以手动完成：对每个文件执行 `jj squash --into <提交> <文件>`。'),
      L('Bookmarks followed the rewritten commits. `jj git push` updates both.', '书签已跟随被重写的提交。`jj git push` 会同时更新两者。'),
    ],
    solution: ['jj absorb', 'jj git push'],
    par: 2,
    suggestions: ['jj log', 'jj diff', 'jj absorb', 'jj squash --into '],
  },
];

export function getChallenge(id: string): ChallengeDef {
  const c = CHALLENGES.find((x) => x.id === id);
  if (!c) throw new Error(`unknown challenge ${id}`);
  return c;
}
