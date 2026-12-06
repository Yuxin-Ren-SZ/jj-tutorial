# Learn jj, interactively

An interactive tutorial for the [Jujutsu (jj)](https://jj-vcs.dev) version control system, in English and 简体中文. Every lesson runs a **simulated jj in the browser**: learners type real commands into a terminal, watch an animated commit graph update, compare each step with Git, and solve challenges that are checked live.

Built with [Astro](https://astro.build) + [Starlight](https://starlight.astro.build) and Preact islands. The output is a static site for GitHub Pages.

## Curriculum

| # | Lesson | Challenges |
| --- | --- | --- |
| 1 | The jj mental model | (playground) |
| 2 | Getting started | `first-commits` |
| 3 | Change IDs and commit IDs | `describe-by-id` |
| 4 | Editing history (edit, squash, split, abandon, restore) | `fix-typo`, `split-mixed` |
| 5 | Branches, merges and rebase | `reorder-stack`, `merge-features` |
| 6 | Bookmarks and remotes | `publish-feature`, `catch-up` |
| 7 | Conflicts are first-class | `resolve-conflict` |
| 8 | The operation log and undo | `undo-mistakes` |
| 9 | Revsets (with a live highlighter) | `revset-queries` |
| 10 | Workflows (squash/edit workflow, absorb, stacked PRs, megamerge) | `absorb-review` |
| | Git → jj cheat sheet, Sandbox, References (official links + sources) | |

## Acknowledgements

Inspired by [Learn Git Branching](https://learngitbranching.js.org/?locale=en_US) ([pcottle/learnGitBranching](https://github.com/pcottle/learnGitBranching)), which made learning Git visual and interactive.

Also recommended: [Steve's Jujutsu Tutorial](https://steveklabnik.github.io/jujutsu-tutorial/) ([steveklabnik/jujutsu-tutorial](https://github.com/steveklabnik/jujutsu-tutorial)).

## Development

```sh
pnpm install
pnpm dev            # http://localhost:4321
pnpm test           # engine unit tests, content self-checks, golden tests vs real jj
pnpm check:i18n     # every page / UI string exists in every locale
pnpm build && pnpm preview
pnpm test:e2e       # browser smoke test against a running site (needs `npx playwright install chromium-headless-shell`)
npx tsx scripts/try.ts --fixture linear 'jj log' 'jj squash'   # poke the simulator from a terminal
```

## Project layout

```
src/
  engine/            # the jj simulator: pure TypeScript, no DOM
    model.ts         #   Commit / View / Operation types
    repo.ts          #   Session (append-only object store + op log + remote), Tx (rewrites + auto-rebase)
    tree.ts          #   file trees, diff3, jj-style first-class conflicts (merge algebra)
    revset.ts        #   revset parser (jj precedence) + evaluator
    graph.ts         #   jj-like ordering, lane layout, text graph renderer
    format.ts        #   terminal output that mirrors jj 0.48
    commands/        #   status/log/new/describe/squash/rebase/bookmark/git/op/…
    shell.ts         #   tokenizer, fake shell (echo, cat, rm, …), command dispatch
    fixtures.ts      #   named starting repos for lessons and challenges
  viz/model.ts       # Session → positioned nodes/edges for the SVG graph
  components/        # Preact islands: Playground, Terminal, CommitGraph, CommandDemo, Challenge, CheatSheet, Sandbox
  components/astro/  # Astro wrappers (pass the page locale to islands), GitVsJj, Sidebar override
  challenges/        # challenge definitions (goals check repo structure, not IDs)
  data/cheatsheet.ts # Git → jj table
  i18n/ui.ts         # UI strings + per-command explanations, per locale
  content/docs/      # lessons (English at the root, zh-cn/ mirrored)
tests/engine/        # Vitest: engine, content self-checks, golden tests
```

## Authoring

**A demo** (step-through, deterministic):

```mdx
import Demo from '~/components/astro/Demo.astro';

<Demo fixture="linear" title="…" steps={[
  { cmd: 'jj new', note: 'Shown under the graph. Supports `code` and **bold**.' },
]} />
```

`note` is optional: without it, the built-in explanation for the command is shown. Every `<Demo>` in every lesson is executed by `pnpm test`, so a broken step fails the build.

**A playground:** `<Playground fixture="remote" suggestions={['jj log']} revsetBox />`

**A Git comparison:** `<GitVsJj goal="…" git={`…`} jj={`…`}>optional note</GitVsJj>`

**A challenge:**
1. Add a fixture in `src/engine/fixtures.ts` if needed. It's built by running commands, so IDs are reproducible.
2. Add a `ChallengeDef` to `src/challenges/index.ts`. Write goals with the helpers (`chain`, `parentIs`, `wcIsEmptyOn`, `fileContains`, `ranLogMatching`, `remoteTarget`, …), plus hints and a `solution`.
3. Add the challenge to `src/challenges/lessons.ts` and use `<Challenge id="…" />` in the lesson in **every** locale.

Tests check that each solution solves its challenge, that the starting state isn't already solved, that the text is translated, and that the lesson pages match `lessons.ts`.

**A locale:** add it to `locales` in `astro.config.mjs` and `LOCALES` in `src/i18n/ui.ts`, fill in every dictionary in `ui.ts`, add a translation to each challenge and cheat-sheet entry, and mirror `src/content/docs/<locale>/`. `pnpm check:i18n` lists anything missing.

## Simulator scope

The simulator models what matters for learning: the working-copy commit and automatic snapshots, change IDs vs commit IDs, automatic rebase of descendants, first-class conflicts (jj's merge algebra with line-level 3-way merge), immutable commits (`trunk()`, untracked remote bookmarks), local and remote bookmarks with tracking, a simulated `origin` (fetch, push with lease checks), and the operation log (`undo`, `redo`, `op restore`, `evolog`). The golden tests (`tests/engine/golden.test.ts`) run the same scenarios through the real `jj` binary and the simulator, and compare the resulting graphs.

Deliberate simplifications:
- No editors or interactive modes: use `-m`, and pass file names to `split` / `squash`. `jj absorb` works per file, not per line.
- Conflict marker labels are generic ("side #1") rather than naming commits.
- Bookmark conflicts, tags, workspaces, `jj fix`, `jj bisect` and templates aren't simulated. The lessons link to the official docs instead.

## Deploying to GitHub Pages

1. Push this repository to GitHub.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Every push to `main` runs `.github/workflows/deploy.yml`, which tests, builds with `SITE=https://<owner>.github.io` and `BASE=/<repo>/`, and deploys.

To serve from a custom domain or a `<user>.github.io` repository, change `SITE` / `BASE` in the workflow (use `BASE=/`).
