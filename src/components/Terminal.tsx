/** @jsxImportSource preact */
import { useEffect, useRef, useState } from 'preact/hooks';
import { hangingIndent, type Line } from '../engine/format';
import { JJ_COMMANDS } from '../engine/shell';

export type TermEntry = { kind: 'cmd'; text: string } | { kind: 'out'; line: Line; error?: boolean } | { kind: 'info'; text: string };

interface Props {
  entries: TermEntry[];
  onSubmit: (line: string) => void;
  placeholder: string;
  input: string;
  setInput: (s: string) => void;
  disabled?: boolean;
  inputRef?: { current: HTMLInputElement | null };
}

const SUBCOMMANDS: Record<string, string[]> = {
  bookmark: ['create', 'delete', 'forget', 'list', 'move', 'rename', 'set', 'track', 'untrack'],
  b: ['create', 'delete', 'forget', 'list', 'move', 'rename', 'set', 'track', 'untrack'],
  git: ['fetch', 'push'],
  op: ['log', 'restore', 'show'],
  operation: ['log', 'restore', 'show'],
};

function complete(input: string): string | null {
  const parts = input.split(' ');
  if (parts[0] !== 'jj') return 'jj '.startsWith(input) && input ? 'jj ' : null;
  const last = parts[parts.length - 1];
  let options: string[] = [];
  if (parts.length === 2) options = Object.keys(JJ_COMMANDS);
  else if (parts.length === 3 && SUBCOMMANDS[parts[1]]) options = SUBCOMMANDS[parts[1]];
  const matches = options.filter((o) => o.startsWith(last));
  if (matches.length === 1) return [...parts.slice(0, -1), matches[0]].join(' ') + ' ';
  if (matches.length > 1) {
    let pre = matches[0];
    for (const m of matches) while (!m.startsWith(pre)) pre = pre.slice(0, -1);
    if (pre.length > last.length) return [...parts.slice(0, -1), pre].join(' ');
  }
  return null;
}

export default function Terminal({ entries, onSubmit, placeholder, input, setInput, disabled, inputRef }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const ownRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  const [history, setHistory] = useState<string[]>([]);
  const [hIdx, setHIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const submit = () => {
    const line = input;
    if (line.trim()) setHistory((h) => [...h.filter((x) => x !== line), line]);
    setHIdx(null);
    setInput('');
    onSubmit(line);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!history.length) return;
      const i = hIdx === null ? history.length - 1 : Math.max(0, hIdx - 1);
      setHIdx(i);
      setInput(history[i]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (hIdx === null) return;
      const i = hIdx + 1;
      if (i >= history.length) {
        setHIdx(null);
        setInput('');
      } else {
        setHIdx(i);
        setInput(history[i]);
      }
    } else if (e.key === 'Tab') {
      const c = complete(input);
      if (c !== null) {
        e.preventDefault();
        setInput(c);
      }
    } else if (e.key === 'l' && e.ctrlKey) {
      e.preventDefault();
      onSubmit('clear');
    }
  };

  return (
    <div class="term" onClick={() => window.getSelection()?.toString() || ref.current?.focus()}>
      <div class="term-out" ref={scroller} role="log" aria-live="polite">
        {entries.map((e, i) => {
          if (e.kind === 'cmd')
            return (
              <div class="term-line cmd" key={i}>
                <span class="prompt">$</span> {e.text}
              </div>
            );
          if (e.kind === 'info')
            return (
              <div class="term-line info" key={i}>
                {e.text}
              </div>
            );
          return (
            <div class="term-line" key={i} style={indentStyle(e.line)}>
              {e.line.length === 0 || (e.line.length === 1 && e.line[0].t === '') ? ' ' : e.line.map((s, j) => (s.c ? <span class={`c-${s.c}`} key={j}>{s.t}</span> : s.t))}
            </div>
          );
        })}
      </div>
      <div class="term-in">
        <span class="prompt">$</span>
        <input
          ref={ref}
          value={input}
          onInput={(e) => setInput((e.target as HTMLInputElement).value)}
          onKeyDown={onKey}
          placeholder={placeholder}
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
          disabled={disabled}
          aria-label="terminal input"
        />
      </div>
    </div>
  );
}

/** Wrapped continuation lines start under the text, not under the graph. */
export function indentStyle(line: Line) {
  const n = hangingIndent(line);
  return n === 2 ? undefined : { paddingLeft: `${n}ch`, textIndent: `-${n}ch` };
}
