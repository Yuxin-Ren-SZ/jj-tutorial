// Command-line front end: tokenizes input, runs fake shell commands that
// edit the working copy, and dispatches `jj …` commands.
import { Out, seg, type Line } from './format';
import { JjError, type Session } from './repo';
import { commit, describe, diff, edit, log, newCmd, next, prev, show, status } from './commands/basic';
import { bookmark, evolog, git, operation, redo, undo } from './commands/refs';
import { absorb, abandon, duplicate, parallelize, rebase, restore, resolve, split, squash } from './commands/rewrite';
import { snapshot, workingFiles, type Ctx, type Explain } from './commands/util';

export interface RunResult {
  ok: boolean;
  lines: Line[];
  explain?: Explain;
  /** True if the repo view changed (graph should re-render/animate). */
  changed: boolean;
  clear?: boolean;
  openEditor?: string;
}

export function tokenize(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) cur += line[++i];
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      continue;
    }
    if (ch === '>' ) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
      if (line[i + 1] === '>') {
        out.push('>>');
        i++;
      } else out.push('>');
      continue;
    }
    cur += ch;
  }
  if (quote) throw new JjError('unterminated quote');
  if (has || cur) out.push(cur);
  return out;
}

type JjCommand = (ctx: Ctx, argv: string[]) => void;

const ALIASES: Record<string, string> = {
  st: 'status',
  ci: 'commit',
  desc: 'describe',
  b: 'bookmark',
  op: 'operation',
  'evolution-log': 'evolog',
};

export const JJ_COMMANDS: Record<string, { run: JjCommand; help: string }> = {
  status: { run: status, help: 'Show high-level repo status [alias: st]' },
  log: { run: log, help: 'Show revision history' },
  show: { run: show, help: 'Show commit description and changes in a revision' },
  diff: { run: diff, help: 'Compare file contents between two revisions' },
  describe: { run: describe, help: 'Update the change description [alias: desc]' },
  new: { run: newCmd, help: 'Create a new, empty change and edit it in the working copy' },
  commit: { run: commit, help: 'Update the description and create a new change on top [alias: ci]' },
  edit: { run: edit, help: 'Sets the specified revision as the working-copy revision' },
  next: { run: next, help: 'Move the working-copy commit to the child revision' },
  prev: { run: prev, help: 'Change the working copy revision relative to the parent revision' },
  squash: { run: squash, help: 'Move changes from a revision into another revision' },
  split: { run: split, help: 'Split a revision in two' },
  abandon: { run: abandon, help: 'Abandon a revision' },
  restore: { run: restore, help: 'Restore paths from another revision' },
  duplicate: { run: duplicate, help: 'Create new changes with the same content as existing ones' },
  rebase: { run: rebase, help: 'Move revisions to different parent(s)' },
  absorb: { run: absorb, help: 'Move changes into the mutable ancestors that last touched those files' },
  parallelize: { run: parallelize, help: 'Parallelize revisions by making them siblings' },
  resolve: { run: resolve, help: 'Resolve conflicted files (--list, --tool :ours / :theirs)' },
  bookmark: { run: bookmark, help: 'Manage bookmarks [alias: b]' },
  git: { run: git, help: 'Commands for working with the (simulated) Git remote' },
  operation: { run: operation, help: 'Commands for working with the operation log [alias: op]' },
  undo: { run: undo, help: 'Undo the last operation' },
  redo: { run: redo, help: 'Redo the most recently undone operation' },
  evolog: { run: evolog, help: 'Show how a change has evolved over time' },
};

const UNSUPPORTED = new Set(['arrange', 'bisect', 'config', 'converge', 'diffedit', 'file', 'fix', 'gerrit', 'interdiff', 'metaedit', 'revert', 'root', 'run', 'sign', 'simplify-parents', 'sparse', 'tag', 'unsign', 'util', 'version', 'workspace']);

export const SHELL_HELP = [
  'Shell commands (they edit files in the working copy):',
  '  echo "text" > file      write a file   (use \\n for new lines)',
  '  echo "text" >> file     append to a file',
  '  cat file                show a file',
  '  ls                      list files',
  '  rm file                 delete a file',
  '  mv old new              rename a file',
  '  touch file              create an empty file',
  '  edit file               open a small editor for a file',
  '  clear                   clear the terminal',
  '',
  'jj commands: type `jj help` for the list.',
];

export function run(s: Session, line: string): RunResult {
  const out = new Out();
  const opsBefore = s.ops.length;
  const viewBefore = s.view;
  const workdirBefore = JSON.stringify(s.workdir);
  const ctx: Ctx = { s, out, argv: [], line: line.trim() };
  let ok = true;
  let clear = false;
  try {
    const argv = tokenize(line.trim());
    if (!argv.length) return { ok: true, lines: [], changed: false };
    const [cmd, ...rest] = argv;
    if (cmd === 'jj') runJj(ctx, rest);
    else if (cmd === 'clear') clear = true;
    else if (cmd === 'help' || cmd === '?') out.text(SHELL_HELP.join('\n'));
    else if (cmd === 'git') {
      throw new JjError('This tutorial simulates jj, not git', ['Every lesson shows the git equivalent next to the jj command.', 'Type `jj help` to see the jj commands.']);
    } else runShell(ctx, cmd, rest);
  } catch (e) {
    ok = false;
    if (e instanceof JjError) {
      out.error(e.message);
      for (const h of e.hints) out.hint(h);
    } else {
      out.error(`internal simulator error: ${(e as Error).message}`);
      console.error(e);
    }
  }
  const changed = s.ops.length !== opsBefore || s.view !== viewBefore || JSON.stringify(s.workdir) !== workdirBefore;
  return { ok, lines: out.lines, explain: ctx.explain, changed, clear, openEditor: ctx.openEditor };
}

function runJj(ctx: Ctx, argv: string[]): void {
  // Strip harmless global flags.
  const globals = new Set(['--no-pager', '--quiet', '--ignore-working-copy', '--no-integrate-operation']);
  argv = argv.filter((a) => !globals.has(a) && !a.startsWith('--color'));
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help' || name === '-h') {
    if (rest[0]) return cmdHelp(ctx, rest[0]);
    ctx.out.text('Jujutsu (simulated subset for this tutorial)\n\nUsage: jj <COMMAND>\n\nCommands:');
    for (const [k, v] of Object.entries(JJ_COMMANDS)) ctx.out.push(seg('  ' + k.padEnd(13), 'bookmark'), seg(v.help));
    ctx.out.text('\nRun `jj <command> --help` for details, or `help` for shell commands.');
    return;
  }
  if (name === '--version' || name === 'version') {
    ctx.out.text('jj 0.48.0 (tutorial simulator)');
    return;
  }
  const full = ALIASES[name] ?? name;
  const entry = JJ_COMMANDS[full];
  if (!entry) {
    if (UNSUPPORTED.has(full))
      throw new JjError(`\`jj ${full}\` isn't simulated in this tutorial`, [`See https://docs.jj-vcs.dev/latest/ for \`jj ${full}\`.`]);
    throw new JjError(`unrecognized subcommand '${name}'`, ['Type `jj help` to list the supported commands.']);
  }
  if (rest.includes('--help') || rest.includes('-h')) return cmdHelp(ctx, full);
  // Every jj command snapshots the working copy first, like real jj.
  snapshot(ctx.s, ctx.line);
  entry.run(ctx, rest);
}

const DETAILED_HELP: Record<string, string> = {
  new: 'Usage: jj new [REVSETS]... [-m MESSAGE] [-A REVSET] [-B REVSET]\n\nCreate a new empty change on top of the given revisions (default: @).\nGiving several revisions creates a merge.\n  -A, --insert-after   insert the new change after a revision\n  -B, --insert-before  insert the new change before a revision',
  describe: 'Usage: jj describe [REVSETS]... -m MESSAGE\n\nSet the description of a change (default: @).',
  commit: 'Usage: jj commit -m MESSAGE [FILES]...\n\nDescribe @ and start a new empty change on top of it.\nWith FILES, only those files are committed; the rest stay in the new @.',
  squash: 'Usage: jj squash [-r REV | --from REVS] [--into REV] [-m MESSAGE] [FILES]...\n\nMove changes from a revision (default @) into another (default: its parent).',
  split: 'Usage: jj split [-r REV] [-m MESSAGE] FILES...\n\nSplit a revision in two: the given FILES go into the first commit.\n(In real jj, omit FILES to choose changes interactively.)',
  rebase: 'Usage: jj rebase [-r REVS | -s REVS | -b REVS] (-o REVS | -A REVS | -B REVS)\n\n  -r  move only these revisions (descendants stay)\n  -s  move these revisions and their descendants\n  -b  move the whole branch (default: -b @)\n  -o, --onto           new parent(s)\n  -A, --insert-after   insert after a revision\n  -B, --insert-before  insert before a revision',
  bookmark: 'Usage: jj bookmark <create|set|move|delete|forget|rename|track|untrack|list> ...\n\n  jj bookmark create NAME [-r REV]\n  jj bookmark move NAME --to REV\n  jj bookmark set NAME -r REV\n  jj bookmark track NAME@origin',
  git: 'Usage: jj git <fetch|push>\n\n  jj git fetch\n  jj git push [-b NAME] [-c REV] [--all] [--deleted]',
  log: 'Usage: jj log [-r REVSET] [-n LIMIT]\n\nDefault revset: @ | ancestors(immutable_heads().., 2) | trunk()',
  operation: 'Usage: jj op <log|restore|show>\n\n  jj op log\n  jj op restore OPERATION_ID',
  restore: 'Usage: jj restore [--from REV] [--into REV] [-c REV] [FILES]...\n\nRestore files from another revision (default: discard changes in @).',
  abandon: 'Usage: jj abandon [REVSETS]... [--retain-bookmarks]\n\nRemove a change; its descendants are rebased onto its parents.',
  resolve: 'Usage: jj resolve [--list] [--tool :ours|:theirs] [-r REV] [FILES]...',
};

function cmdHelp(ctx: Ctx, name: string): void {
  const full = ALIASES[name] ?? name;
  const e = JJ_COMMANDS[full];
  if (!e) throw new JjError(`unrecognized subcommand '${name}'`);
  ctx.out.text(e.help);
  if (DETAILED_HELP[full]) ctx.out.text('\n' + DETAILED_HELP[full]);
}

// ---------------------------------------------------------------------------
// Fake shell
// ---------------------------------------------------------------------------

function unescape(s: string): string {
  return s.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
}

function runShell(ctx: Ctx, cmd: string, args: string[]): void {
  const s = ctx.s;
  const files = () => {
    if (!s.workdir) s.workdir = { ...workingFiles(s) };
    return s.workdir;
  };
  const checkPath = (p: string | undefined): string => {
    if (!p) throw new JjError(`${cmd}: missing file operand`);
    if (!/^[A-Za-z0-9._\-/]+$/.test(p) || p.startsWith('/') || p.includes('..')) throw new JjError(`${cmd}: invalid file name: ${p}`);
    return p;
  };
  switch (cmd) {
    case 'echo':
    case 'printf': {
      const redir = args.findIndex((a) => a === '>' || a === '>>');
      const words = (redir >= 0 ? args.slice(0, redir) : args).filter((w, i) => !(i === 0 && w === '-e' && cmd === 'echo'));
      let text = unescape(words.join(' '));
      if (cmd === 'echo') text += '\n';
      if (redir < 0) {
        ctx.out.text(text.replace(/\n$/, ''));
        return;
      }
      const path = checkPath(args[redir + 1]);
      const f = files();
      f[path] = args[redir] === '>>' ? (f[path] ?? '') + text : text;
      ctx.explain = { key: 'shell-write', params: { path } };
      return;
    }
    case 'cat': {
      const cur = workingFiles(s);
      for (const p of args) {
        if (!(p in cur)) throw new JjError(`cat: ${p}: No such file or directory`);
        const lines = cur[p].replace(/\n$/, '').split('\n');
        for (const l of lines) {
          const cls = /^(<{7}|>{7}|%{7}|\+{7}|-{7}|\\{7})/.test(l) ? 'conflict' : undefined;
          ctx.out.push(seg(l, cls));
        }
      }
      return;
    }
    case 'ls': {
      const names = Object.keys(workingFiles(s)).sort();
      if (names.length) ctx.out.text(names.join('  '));
      return;
    }
    case 'rm': {
      const f = files();
      for (const p of args.filter((a) => !a.startsWith('-'))) {
        if (!(p in f)) throw new JjError(`rm: ${p}: No such file or directory`);
        delete f[p];
      }
      ctx.explain = { key: 'shell-write', params: { path: args.join(' ') } };
      return;
    }
    case 'touch': {
      const f = files();
      for (const p of args) if (!(checkPath(p) in f)) f[p] = '';
      return;
    }
    case 'mv': {
      const [a, b] = args;
      const f = files();
      if (!a || !(a in f)) throw new JjError(`mv: ${a ?? ''}: No such file or directory`);
      f[checkPath(b)] = f[a];
      delete f[a];
      return;
    }
    case 'edit':
    case 'vim':
    case 'vi':
    case 'nano':
    case 'code': {
      const p = checkPath(args[0]);
      ctx.openEditor = p;
      return;
    }
    case 'pwd':
      ctx.out.text('/home/learner/project');
      return;
    case 'cd':
      return;
    default:
      throw new JjError(`command not found: ${cmd}`, ['Type `help` for available shell commands, or `jj help` for jj commands.']);
  }
}

/** Write a file in the working copy (used by the editor modal). */
export function writeFile(s: Session, path: string, content: string): void {
  if (!s.workdir) s.workdir = { ...workingFiles(s) };
  s.workdir[path] = content;
}
