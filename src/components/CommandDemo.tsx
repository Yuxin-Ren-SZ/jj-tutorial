/** @jsxImportSource preact */
import { useMemo, useState } from 'preact/hooks';
import { loadFixture } from '../engine/fixtures';
import { run } from '../engine/shell';
import type { Line } from '../engine/format';
import { buildGraphModel } from '../viz/model';
import { explainText, t, toLocale } from '../i18n/ui';
import CommitGraph from './CommitGraph';
import { indentStyle } from './Terminal';
import { renderInlineCode } from './Playground';

export interface DemoStep {
  cmd: string;
  /** Explanation shown for this step (falls back to the built-in explanation). */
  note?: string;
  /** The command is meant to fail (to show an error); checked by the content tests. */
  fails?: boolean;
}

interface Props {
  fixture?: string;
  setup?: string[];
  steps: DemoStep[];
  title?: string;
  locale?: string;
  showCommitIds?: boolean;
}

interface Frame {
  out: Line[];
  ok: boolean;
  note: string;
  model: ReturnType<typeof buildGraphModel>;
}

export default function CommandDemo({ fixture = 'empty', setup = [], steps, title, locale: loc, showCommitIds }: Props) {
  const locale = toLocale(loc);
  // Pre-compute every frame deterministically.
  const frames = useMemo(() => {
    const s = loadFixture(fixture);
    for (const l of setup) run(s, l);
    const out: Frame[] = [{ out: [], ok: true, note: t(locale, 'demo.start'), model: buildGraphModel(s) }];
    for (const st of steps) {
      const r = run(s, st.cmd);
      const note = st.note ?? (r.explain ? explainText(locale, r.explain.key, r.explain.params) : '');
      out.push({ out: r.lines, ok: r.ok, note, model: buildGraphModel(s) });
    }
    return out;
  }, [fixture, steps.map((x) => x.cmd).join('\n')]);
  const [i, setI] = useState(0);
  const frame = frames[i];
  const done = i === steps.length;

  return (
    <div class="demo not-content">
      <div class="demo-head">
        <span class="demo-title">{title ?? 'Demo'}</span>
        <span class="demo-progress">
          {locale === 'zh-cn' ? `${t(locale, 'demo.step')} ${i} ${t(locale, 'demo.of')} ${steps.length} 步` : `${t(locale, 'demo.step')} ${i} ${t(locale, 'demo.of')} ${steps.length}`}
        </span>
        <div class="demo-controls">
          <button onClick={() => setI(0)} disabled={i === 0}>
            ⏮ {t(locale, 'demo.restart')}
          </button>
          <button onClick={() => setI(Math.max(0, i - 1))} disabled={i === 0}>
            ← {t(locale, 'demo.prev')}
          </button>
          <button class="primary" onClick={() => setI(Math.min(steps.length, i + 1))} disabled={done}>
            {t(locale, 'demo.next')} →
          </button>
        </div>
      </div>
      <div class="demo-body">
        <ol class="demo-steps">
          {steps.map((st, k) => (
            <li key={k} class={`${k + 1 === i ? 'current' : k + 1 < i ? 'done' : ''}${frames[k + 1].ok ? '' : ' failed'}`} onClick={() => setI(k + 1)}>
              <span class="prompt">$</span> {st.cmd}
              {k + 1 === i && frames[k + 1].out.length > 0 && (
                <div class="demo-out">
                  {frames[k + 1].out.slice(0, 14).map((l, j) => (
                    <div key={j} style={indentStyle(l)}>{l.map((sg, m) => (sg.c ? <span class={`c-${sg.c}`} key={m}>{sg.t}</span> : sg.t))}</div>
                  ))}
                  {frames[k + 1].out.length > 14 && <div>…</div>}
                </div>
              )}
            </li>
          ))}
        </ol>
        <div class="demo-graph">
          <div class="pg-graph">
            <CommitGraph model={frame.model} locale={locale} version={i} showCommitIds={showCommitIds} />
          </div>
          <div class="demo-note" aria-live="polite">
            {done && !frame.note ? t(locale, 'demo.done') : renderInlineCode(frame.note)}
          </div>
        </div>
      </div>
    </div>
  );
}
