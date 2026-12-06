// A subset of jj's revset language. Precedence follows `jj help -k revsets`:
//   f(x) > x- x+ > p:x > :: .. > ~x > & ~ > |
import { ROOT_COMMIT_ID } from './ids';
import type { View } from './model';
import { JjError, type Session } from './repo';
import { conflictedPaths, diffTrees } from './tree';

type Tok =
  | { k: 'ident'; v: string }
  | { k: 'str'; v: string }
  | { k: 'op'; v: string };

const IDENT = /[A-Za-z0-9_@/*?]/;

export function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      let v = '';
      while (j < src.length && src[j] !== ch) {
        if (src[j] === '\\' && ch === '"' && j + 1 < src.length) {
          const n = src[j + 1];
          v += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
        } else v += src[j++];
      }
      if (j >= src.length) throw new JjError(`Failed to parse revset: unterminated string`);
      toks.push({ k: 'str', v });
      i = j + 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '::' || two === '..') {
      toks.push({ k: 'op', v: two });
      i += 2;
      continue;
    }
    if ('()|&~,:=+-'.includes(ch)) {
      toks.push({ k: 'op', v: ch });
      i++;
      continue;
    }
    if (IDENT.test(ch) || ch === '.') {
      let j = i;
      let v = '';
      while (j < src.length) {
        const c = src[j];
        if (IDENT.test(c)) v += src[j++];
        else if (c === '.' && src[j + 1] !== '.' && v && IDENT.test(src[j + 1] ?? '')) v += src[j++];
        else if ((c === '-' || c === '+') && v && /[A-Za-z0-9_]/.test(src[j + 1] ?? '') && v !== '@') v += src[j++];
        else break;
      }
      if (!v) throw new JjError(`Failed to parse revset: unexpected '${ch}'`);
      toks.push({ k: 'ident', v });
      i = j;
      continue;
    }
    throw new JjError(`Failed to parse revset: unexpected character '${ch}'`);
  }
  return toks;
}

export type Node =
  | { t: 'sym'; v: string }
  | { t: 'str'; v: string }
  | { t: 'pat'; kind: string; v: string }
  | { t: 'fn'; name: string; args: Node[]; kwargs: Record<string, Node> }
  | { t: 'not'; x: Node }
  | { t: 'bin'; op: '|' | '&' | '~'; a: Node; b: Node }
  | { t: 'post'; op: '-' | '+'; x: Node }
  | { t: 'range'; op: '::' | '..'; a: Node | null; b: Node | null };

class Parser {
  i = 0;
  constructor(public toks: Tok[]) {}
  peek(): Tok | undefined {
    return this.toks[this.i];
  }
  isOp(v: string): boolean {
    const t = this.peek();
    return !!t && t.k === 'op' && t.v === v;
  }
  eat(v: string): void {
    if (!this.isOp(v)) throw new JjError(`Failed to parse revset: expected '${v}'`);
    this.i++;
  }
  parseExpr(): Node {
    let a = this.parseAnd();
    while (this.isOp('|')) {
      this.i++;
      a = { t: 'bin', op: '|', a, b: this.parseAnd() };
    }
    return a;
  }
  parseAnd(): Node {
    let a = this.parseNot();
    while (this.isOp('&') || this.isOp('~')) {
      const op = (this.toks[this.i++] as { v: '&' | '~' }).v;
      a = { t: 'bin', op, a, b: this.parseNot() };
    }
    return a;
  }
  parseNot(): Node {
    if (this.isOp('~')) {
      this.i++;
      return { t: 'not', x: this.parseNot() };
    }
    return this.parseRange();
  }
  startsOperand(): boolean {
    const t = this.peek();
    if (!t) return false;
    return t.k !== 'op' || t.v === '(';
  }
  parseRange(): Node {
    if (this.isOp('::') || this.isOp('..')) {
      const op = (this.toks[this.i++] as { v: '::' | '..' }).v;
      const b = this.startsOperand() ? this.parsePostfix() : null;
      return { t: 'range', op, a: null, b };
    }
    const a = this.parsePostfix();
    if (this.isOp('::') || this.isOp('..')) {
      const op = (this.toks[this.i++] as { v: '::' | '..' }).v;
      const b = this.startsOperand() ? this.parsePostfix() : null;
      return { t: 'range', op, a, b };
    }
    return a;
  }
  parsePostfix(): Node {
    let x = this.parsePrimary();
    while (this.isOp('-') || this.isOp('+')) {
      const op = (this.toks[this.i++] as { v: '-' | '+' }).v;
      x = { t: 'post', op, x };
    }
    return x;
  }
  parsePrimary(): Node {
    const t = this.peek();
    if (!t) throw new JjError('Failed to parse revset: unexpected end of input');
    if (t.k === 'op' && t.v === '(') {
      this.i++;
      const e = this.parseExpr();
      this.eat(')');
      return e;
    }
    if (t.k === 'str') {
      this.i++;
      return { t: 'str', v: t.v };
    }
    if (t.k === 'ident') {
      this.i++;
      // pattern kind  e.g. substring:"foo"
      if (this.isOp(':') && /^(exact|glob|substring|regex)(-i)?$/.test(t.v)) {
        this.i++;
        const v = this.peek();
        if (!v || v.k === 'op') throw new JjError('Failed to parse revset: expected pattern after ' + t.v + ':');
        this.i++;
        return { t: 'pat', kind: t.v, v: v.v };
      }
      if (this.isOp('(')) {
        this.i++;
        const args: Node[] = [];
        const kwargs: Record<string, Node> = {};
        while (!this.isOp(')')) {
          const save = this.i;
          const k = this.peek();
          if (k && k.k === 'ident' && this.toks[this.i + 1]?.k === 'op' && (this.toks[this.i + 1] as { v: string }).v === '=') {
            this.i += 2;
            kwargs[k.v] = this.parseExpr();
          } else {
            this.i = save;
            args.push(this.parseExpr());
          }
          if (this.isOp(',')) this.i++;
          else break;
        }
        this.eat(')');
        return { t: 'fn', name: t.v, args, kwargs };
      }
      return { t: 'sym', v: t.v };
    }
    throw new JjError(`Failed to parse revset: unexpected '${t.v}'`);
  }
}

export function parseRevset(src: string): Node {
  const p = new Parser(tokenize(src));
  if (!p.peek()) throw new JjError('Failed to parse revset: empty expression');
  const n = p.parseExpr();
  if (p.peek()) throw new JjError(`Failed to parse revset: unexpected '${(p.peek() as { v: string }).v}'`);
  return n;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export function matchPattern(node: Node, text: string): boolean {
  let kind = 'glob';
  let v: string;
  if (node.t === 'pat') {
    kind = node.kind;
    v = node.v;
  } else if (node.t === 'str' || node.t === 'sym') v = node.v;
  else throw new JjError('Expected a string pattern');
  const ci = kind.endsWith('-i');
  const base = ci ? kind.slice(0, -2) : kind;
  const a = ci ? text.toLowerCase() : text;
  const b = ci ? v.toLowerCase() : v;
  switch (base) {
    case 'exact':
      return a === b;
    case 'substring':
      return a.includes(b);
    case 'regex':
      return new RegExp(v, ci ? 'i' : '').test(text);
    default: {
      const re = '^' + b.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
      return new RegExp(re, 's').test(a);
    }
  }
}

export class RevsetContext {
  readonly visibleIds: Set<string>;
  constructor(
    public s: Session,
    public view: View = s.view,
  ) {
    this.visibleIds = s.visibleIds(view);
  }

  resolveSymbol(sym: string): string {
    const { s, view } = this;
    if (sym === '@') return view.wc;
    if (sym in view.bookmarks) return view.bookmarks[sym];
    if (sym in view.remoteBookmarks) return view.remoteBookmarks[sym];
    if (/^[k-z]+$/.test(sym)) {
      const m = [...this.visibleIds].filter((id) => s.get(id).changeId.startsWith(sym));
      const changes = new Set(m.map((id) => s.get(id).changeId));
      if (changes.size > 1) throw new JjError(`Change ID prefix \`${sym}\` is ambiguous`);
      if (m.length > 1) throw new JjError(`Change ID \`${sym}\` is divergent`);
      if (m.length === 1) return m[0];
    }
    if (/^[0-9a-f]+$/.test(sym)) {
      let m = [...this.visibleIds].filter((id) => id.startsWith(sym));
      if (!m.length) m = [...s.store.keys()].filter((id) => id.startsWith(sym));
      if (m.length > 1) throw new JjError(`Commit ID prefix \`${sym}\` is ambiguous`);
      if (m.length === 1) return m[0];
    }
    const hints: string[] = [];
    if (sym.endsWith('@origin') || Object.keys(view.remoteBookmarks).length) {
      const name = sym.replace(/@origin$/, '');
      if (view.remoteBookmarks[`${name}@origin`]) hints.push(`Did you mean \`${name}@origin\`?`);
    }
    throw new JjError(`Revision \`${sym}\` doesn't exist`, hints);
  }

  eval(n: Node): Set<string> {
    const { s, view } = this;
    switch (n.t) {
      case 'sym':
      case 'str':
        return new Set([this.resolveSymbol(n.v)]);
      case 'pat':
        throw new JjError(`Pattern \`${n.kind}:${n.v}\` is not a revision`);
      case 'not': {
        const x = this.eval(n.x);
        return new Set([...this.visibleIds].filter((id) => !x.has(id)));
      }
      case 'bin': {
        const a = this.eval(n.a);
        const b = this.eval(n.b);
        if (n.op === '|') return new Set([...a, ...b]);
        if (n.op === '&') return new Set([...a].filter((x) => b.has(x)));
        return new Set([...a].filter((x) => !b.has(x)));
      }
      case 'post': {
        const x = this.eval(n.x);
        if (n.op === '-') return new Set([...x].flatMap((id) => s.get(id).parents));
        return new Set(s.visible(view).filter((c) => c.parents.some((p) => x.has(p))).map((c) => c.commitId));
      }
      case 'range': {
        const all = this.visibleIds;
        const anc = (x: Set<string>) => s.ancestors(x);
        if (n.op === '::') {
          const a = n.a ? s.descendants(this.eval(n.a), view) : all;
          const b = n.b ? anc(this.eval(n.b)) : all;
          return new Set([...a].filter((x) => b.has(x)));
        }
        const exclude = n.a ? anc(this.eval(n.a)) : new Set([ROOT_COMMIT_ID]);
        const b = n.b ? anc(this.eval(n.b)) : all;
        return new Set([...b].filter((x) => !exclude.has(x)));
      }
      case 'fn':
        return this.call(n.name, n.args, n.kwargs);
    }
  }

  private filter(pred: (id: string) => boolean): Set<string> {
    return new Set([...this.visibleIds].filter(pred));
  }

  private heads(x: Set<string>): Set<string> {
    const s = this.s;
    const nonHeads = new Set<string>();
    for (const id of x) for (const a of s.ancestors(s.get(id).parents)) nonHeads.add(a);
    return new Set([...x].filter((id) => !nonHeads.has(id)));
  }

  private call(name: string, args: Node[], kwargs: Record<string, Node>): Set<string> {
    const { s, view } = this;
    const arg = (i: number) => {
      if (!args[i]) throw new JjError(`Function \`${name}\`: expected an argument`);
      return this.eval(args[i]);
    };
    const num = (i: number, dflt: number) => {
      const a = args[i];
      if (!a) return dflt;
      if (a.t !== 'sym' && a.t !== 'str') throw new JjError(`Function \`${name}\`: expected a number`);
      const v = Number(a.v);
      if (Number.isNaN(v)) throw new JjError(`Function \`${name}\`: expected a number`);
      return v;
    };
    const desc = (id: string) => {
      const d = s.get(id).description;
      return d ? d + '\n' : '';
    };
    switch (name) {
      case 'all':
        return new Set(this.visibleIds);
      case 'none':
        return new Set();
      case 'root':
        return new Set([ROOT_COMMIT_ID]);
      case 'visible_heads':
        return this.heads(this.visibleIds);
      case 'heads':
        return this.heads(arg(0));
      case 'roots': {
        const x = arg(0);
        return new Set([...x].filter((id) => ![...s.ancestors(s.get(id).parents)].some((a) => x.has(a))));
      }
      case 'parents':
        return new Set([...arg(0)].flatMap((id) => s.get(id).parents));
      case 'children': {
        const x = arg(0);
        return new Set(s.visible(view).filter((c) => c.parents.some((p) => x.has(p))).map((c) => c.commitId));
      }
      case 'ancestors': {
        const depth = num(1, Infinity);
        let frontier = [...arg(0)];
        const out = new Set<string>(frontier);
        for (let d = 1; d < depth && frontier.length; d++) {
          frontier = frontier.flatMap((id) => s.get(id).parents).filter((p) => !out.has(p));
          frontier.forEach((p) => out.add(p));
        }
        return out;
      }
      case 'descendants':
        return s.descendants(arg(0), view);
      case 'connected': {
        const x = arg(0);
        const d = s.descendants(x, view);
        const a = s.ancestors(x);
        return new Set([...d].filter((id) => a.has(id)));
      }
      case 'present':
        try {
          return arg(0);
        } catch {
          return new Set();
        }
      case 'latest': {
        const x = [...arg(0)];
        const n = num(1, 1);
        x.sort((a, b) => s.get(b).timestamp - s.get(a).timestamp);
        return new Set(x.slice(0, n));
      }
      case 'trunk':
        return new Set([s.trunk(view)]);
      case 'bookmarks':
        return new Set(
          Object.entries(view.bookmarks)
            .filter(([k]) => !args[0] || matchPattern(args[0], k))
            .map(([, v]) => v),
        );
      case 'remote_bookmarks':
      case 'tracked_remote_bookmarks':
      case 'untracked_remote_bookmarks': {
        const remotePat = kwargs.remote ?? args[1];
        return new Set(
          Object.entries(view.remoteBookmarks)
            .filter(([k]) => {
              const at = k.lastIndexOf('@');
              const nm = k.slice(0, at);
              const remote = k.slice(at + 1);
              if (args[0] && !matchPattern(args[0], nm)) return false;
              if (remotePat && !matchPattern(remotePat, remote)) return false;
              if (name === 'tracked_remote_bookmarks') return view.tracked.includes(nm);
              if (name === 'untracked_remote_bookmarks') return !view.tracked.includes(nm);
              return true;
            })
            .map(([, v]) => v),
        );
      }
      case 'tags':
        return new Set();
      case 'mine':
        return this.filter((id) => s.get(id).author.toLowerCase() === s.user.toLowerCase());
      case 'author':
      case 'author_email':
      case 'author_name':
        return this.filter((id) => {
          const email = s.get(id).author;
          const nm = email.split('@')[0];
          if (name === 'author_email') return matchPattern(args[0], email);
          if (name === 'author_name') return matchPattern(args[0], nm);
          return matchPattern(args[0], email) || matchPattern(args[0], nm);
        });
      case 'empty':
        return this.filter((id) => s.isEmpty(s.get(id)));
      case 'conflicts':
        return this.filter((id) => conflictedPaths(s.get(id).tree).length > 0);
      case 'merges':
        return this.filter((id) => s.get(id).parents.length > 1);
      case 'description':
        if (!args[0]) throw new JjError('Function `description`: expected 1 argument');
        return this.filter((id) => matchPattern(args[0], desc(id)));
      case 'subject':
        if (!args[0]) throw new JjError('Function `subject`: expected 1 argument');
        return this.filter((id) => matchPattern(args[0], s.get(id).description.split('\n')[0]));
      case 'files':
        if (!args[0]) throw new JjError('Function `files`: expected 1 argument');
        return this.filter((id) => {
          const c = s.get(id);
          return diffTrees(s.parentTree(c.parents), c.tree).some((f) => matchPattern(args[0], f.path));
        });
      case 'immutable_heads':
        return new Set(s.immutableHeads(view));
      case 'immutable': {
        const imm = s.immutableSet(view);
        return this.filter((id) => imm.has(id));
      }
      case 'mutable': {
        const imm = s.immutableSet(view);
        return this.filter((id) => !imm.has(id));
      }
      case 'working_copies':
        return new Set([view.wc]);
      default:
        throw new JjError(`Function \`${name}\` doesn't exist`, [
          'This tutorial simulates a subset of jj. See `jj help -k revsets` for the full list.',
        ]);
    }
  }
}

export function evalRevset(s: Session, src: string, view: View = s.view): Set<string> {
  const ctx = new RevsetContext(s, view);
  return ctx.eval(parseRevset(src));
}

/** Resolve a revset that must name exactly one revision. */
export function resolveSingle(s: Session, src: string, view: View = s.view): string {
  const r = evalRevset(s, src, view);
  if (r.size === 0) throw new JjError(`Revset \`${src}\` didn't resolve to any revisions`, descHint(src));
  if (r.size > 1) {
    throw new JjError(`Revset \`${src}\` resolved to more than one revision`, [
      `The revset \`${src}\` resolved to these revisions:`,
      ...[...r].slice(0, 5).map((id) => {
        const c = s.get(id);
        return `  ${c.changeId.slice(0, 8)} ${c.commitId.slice(0, 8)} ${c.description.split('\n')[0] || '(no description set)'}`;
      }),
    ]);
  }
  return [...r][0];
}

export function resolveMany(s: Session, src: string, view: View = s.view): string[] {
  const r = evalRevset(s, src, view);
  if (r.size === 0) throw new JjError(`Revset \`${src}\` didn't resolve to any revisions`, descHint(src));
  // Topological order (parents first).
  return s.visible(view).map((c) => c.commitId).filter((id) => r.has(id)).concat([...r].filter((id) => !s.visibleIds(view).has(id)));
}

function descHint(src: string): string[] {
  if (/description\(\s*"[^:*]*"\s*\)/.test(src))
    return ['Descriptions end with a newline. Try `subject("…")` or `description(substring:"…")`.'];
  return [];
}
