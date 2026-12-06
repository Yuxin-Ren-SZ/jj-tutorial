/** @jsxImportSource preact */
import { useMemo, useRef, useState } from 'preact/hooks';
import { loadFixture } from '../engine/fixtures';
import { run, writeFile, type RunResult } from '../engine/shell';
import type { Session } from '../engine/repo';
import { workingFiles } from '../engine/commands/util';
import { buildGraphModel } from '../viz/model';
import { explainText, t, toLocale, type Locale } from '../i18n/ui';
import CommitGraph from './CommitGraph';
import Terminal, { type TermEntry } from './Terminal';

export interface PlaygroundApi {
  run: (line: string) => RunResult;
  reset: () => void;
  session: () => Session;
}

export interface PlaygroundProps {
  fixture?: string;
  locale?: string;
  /** Commands run silently on load (after the fixture). */
  setup?: string[];
  /** Clickable command suggestions. */
  suggestions?: string[];
  /** Show the revset highlighter box. */
  revsetBox?: boolean;
  /** Initial value for the revset highlighter. */
  highlight?: string;
  height?: number;
  title?: string;
  onCommand?: (s: Session, r: RunResult, line: string) => void;
  onReset?: (s: Session) => void;
  onReady?: (api: PlaygroundApi) => void;
  /** Disable typing (used while replaying). */
  locked?: boolean;
  compact?: boolean;
}

function makeSession(fixture: string, setup: string[] = []): Session {
  const s = loadFixture(fixture);
  for (const l of setup) run(s, l);
  return s;
}

export default function Playground(props: PlaygroundProps) {
  const locale: Locale = toLocale(props.locale);
  const fixture = props.fixture ?? 'empty';
  const sessionRef = useRef<Session | null>(null);
  if (!sessionRef.current) sessionRef.current = makeSession(fixture, props.setup);
  const [version, setVersion] = useState(0);
  const [entries, setEntries] = useState<TermEntry[]>([{ kind: 'info', text: t(locale, 'pg.welcome') }]);
  const [input, setInput] = useState('');
  const [explain, setExplain] = useState<string>('');
  const [tab, setTab] = useState<'graph' | 'files' | 'oplog'>('graph');
  const [showIds, setShowIds] = useState(false);
  const [highlight, setHighlight] = useState(props.highlight ?? '');
  const [editor, setEditor] = useState<{ path: string; text: string } | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const s = sessionRef.current;
  const model = useMemo(() => buildGraphModel(s, { highlight: props.revsetBox ? highlight : undefined }), [version, highlight]);

  const exec = (line: string): RunResult => {
    const r = run(s, line);
    if (r.clear) {
      setEntries([]);
      return r;
    }
    const newEntries: TermEntry[] = [{ kind: 'cmd', text: line }, ...r.lines.map((l) => ({ kind: 'out' as const, line: l, error: !r.ok }))];
    setEntries((e) => [...e, ...newEntries].slice(-600));
    if (r.explain) setExplain(explainText(locale, r.explain.key, r.explain.params));
    else if (!r.ok) setExplain('');
    if (r.openEditor) {
      const files = workingFiles(s);
      setEditor({ path: r.openEditor, text: files[r.openEditor] ?? '' });
    }
    if (r.changed) setVersion((v) => v + 1);
    props.onCommand?.(s, r, line);
    return r;
  };

  const reset = () => {
    sessionRef.current = makeSession(fixture, props.setup);
    setEntries([{ kind: 'info', text: t(locale, 'pg.welcome') }]);
    setExplain('');
    setEditor(null);
    setVersion((v) => v + 1);
    props.onReset?.(sessionRef.current);
  };

  // Expose an API to parents (challenges, demos).
  const apiRef = useRef<PlaygroundApi | null>(null);
  if (!apiRef.current && props.onReady) {
    apiRef.current = { run: (l) => execRef.current(l), reset: () => resetRef.current(), session: () => sessionRef.current! };
    props.onReady(apiRef.current);
  }
  const execRef = useRef(exec);
  execRef.current = exec;
  const resetRef = useRef(reset);
  resetRef.current = reset;

  const pick = (id: string) => {
    setInput((cur) => (cur && !cur.endsWith(' ') ? cur + ' ' : cur) + id);
    inputRef.current?.focus();
  };

  const files = workingFiles(s);
  const height = props.height ?? 420;

  return (
    <div class={`pg not-content${props.compact ? ' compact' : ''}`} data-version={version}>
      <div class="pg-bar">
        <span class="pg-title">{props.title ?? t(locale, 'pg.title')}</span>
        <div class="pg-tabs" role="tablist">
          {(['graph', 'files', 'oplog'] as const).map((k) => (
            <button role="tab" aria-selected={tab === k} class={tab === k ? 'on' : ''} onClick={() => setTab(k)} key={k}>
              {t(locale, `pg.${k}`)}
            </button>
          ))}
        </div>
        <label class="pg-toggle">
          <input type="checkbox" checked={showIds} onChange={(e) => setShowIds((e.target as HTMLInputElement).checked)} />
          {t(locale, 'pg.showCommitIds')}
        </label>
        <button class="pg-reset" onClick={reset} title={t(locale, 'pg.reset')}>
          ↺ {t(locale, 'pg.reset')}
        </button>
      </div>
      <div class="pg-body" style={{ '--pg-h': `${height}px` }}>
        <div class="pg-term">
          <Terminal entries={entries} onSubmit={(l) => exec(l)} placeholder={t(locale, 'pg.placeholder')} input={input} setInput={setInput} disabled={props.locked} inputRef={inputRef} />
          {props.suggestions && props.suggestions.length > 0 && (
            <div class="pg-suggest">
              <span>{t(locale, 'pg.try')}</span>
              {props.suggestions.map((c) => (
                <button
                  key={c}
                  onClick={() => {
                    setInput(c);
                    inputRef.current?.focus();
                  }}
                >
                  <code>{c}</code>
                </button>
              ))}
            </div>
          )}
        </div>
        <div class="pg-side">
          {tab === 'graph' && (
            <>
              {props.revsetBox && (
                <div class="pg-revset">
                  <label>
                    {t(locale, 'pg.highlight')}
                    <input value={highlight} placeholder={t(locale, 'pg.highlightPh')} onInput={(e) => setHighlight((e.target as HTMLInputElement).value)} spellcheck={false} />
                  </label>
                  <span class={`pg-revset-status${model.error ? ' err' : ''}`}>
                    {model.error ? model.error : model.matchCount !== null ? `${model.matchCount} ${t(locale, 'pg.matches')}` : ''}
                  </span>
                </div>
              )}
              <div class="pg-graph">
                <CommitGraph model={model} locale={locale} showCommitIds={showIds} onPick={pick} version={version} />
              </div>
              <div class="pg-legend">
                <span><i class="cg-node wc">@</i>{t(locale, 'pg.legend.wc')}</span>
                <span><i class="cg-node" />{t(locale, 'pg.legend.mutable')}</span>
                <span><i class="cg-node immutable" />{t(locale, 'pg.legend.immutable')}</span>
                <span><i class="cg-node conflict">×</i>{t(locale, 'pg.legend.conflict')}</span>
              </div>
            </>
          )}
          {tab === 'files' && (
            <div class="pg-files">
              {Object.keys(files).length === 0 && <p class="muted">{t(locale, 'pg.noFiles')}</p>}
              {Object.keys(files)
                .sort()
                .map((p) => (
                  <details key={p} open={openFile === p} onToggle={(e) => (e.target as HTMLDetailsElement).open && setOpenFile(p)}>
                    <summary>
                      <code>{p}</code>
                      <button
                        class="pg-edit"
                        onClick={(e) => {
                          e.preventDefault();
                          setEditor({ path: p, text: files[p] });
                        }}
                      >
                        ✎
                      </button>
                    </summary>
                    <pre>
                      {files[p].split('\n').map((l, i) => (
                        <div key={i} class={/^(<{7}|>{7}|%{7}|\+{7}|-{7})/.test(l) ? 'c-conflict' : ''}>
                          {l || ' '}
                        </div>
                      ))}
                    </pre>
                  </details>
                ))}
            </div>
          )}
          {tab === 'oplog' && (
            <ol class="pg-oplog" reversed>
              {[...s.ops].reverse().map((op, i) => (
                <li key={op.id} class={i === 0 ? 'head' : ''}>
                  <code class="op-id">{op.id}</code> {op.description}
                  <div class="op-args">{op.args}</div>
                  {i > 0 && (
                    <button class="op-restore" onClick={() => exec(`jj op restore ${op.id}`)}>
                      jj op restore
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
          <div class={`pg-explain${explain ? ' on' : ''}`} aria-live="polite">
            {explain ? renderInlineCode(explain) : t(locale, 'pg.clickHint')}
          </div>
        </div>
      </div>
      {editor && (
        <div class="pg-editor" role="dialog" aria-label={`${t(locale, 'pg.editing')} ${editor.path}`}>
          <div class="pg-editor-bar">
            {t(locale, 'pg.editing')} <code>{editor.path}</code>
          </div>
          <textarea value={editor.text} onInput={(e) => setEditor({ ...editor, text: (e.target as HTMLTextAreaElement).value })} spellcheck={false} autofocus />
          <div class="pg-editor-actions">
            <button onClick={() => setEditor(null)}>{t(locale, 'pg.editorCancel')}</button>
            <button
              class="primary"
              onClick={() => {
                let text = editor.text;
                if (text && !text.endsWith('\n')) text += '\n';
                writeFile(s, editor.path, text);
                setEntries((e) => [...e, { kind: 'cmd', text: `edit ${editor.path}` }]);
                setExplain(explainText(locale, 'shell-write', { path: editor.path }));
                setEditor(null);
                setVersion((v) => v + 1);
                inputRef.current?.focus();
              }}
            >
              {t(locale, 'pg.editorSave')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Render `code`, **bold** and *emphasis* inside short explanation text. */
export function renderInlineCode(text: string) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/).map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}
