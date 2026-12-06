/** @jsxImportSource preact */
import { useEffect, useRef, useState } from 'preact/hooks';
import { getChallenge, type History } from '../challenges';
import { loadFixture } from '../engine/fixtures';
import type { Session } from '../engine/repo';
import { t, toLocale } from '../i18n/ui';
import Playground, { renderInlineCode, type PlaygroundApi } from './Playground';

const STORAGE_KEY = 'jj-tutorial-progress';

export function loadProgress(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function saveProgress(id: string) {
  try {
    const p = loadProgress();
    p[id] = true;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
    window.dispatchEvent(new CustomEvent('jj-progress'));
  } catch {
    /* storage unavailable */
  }
}

interface Props {
  id: string;
  locale?: string;
  height?: number;
}

export default function Challenge({ id, locale: loc, height }: Props) {
  const locale = toLocale(loc);
  const ch = getChallenge(id);
  const initial = useRef<Session>(loadFixture(ch.fixture));
  const api = useRef<PlaygroundApi | null>(null);
  const history = useRef<History>({ commands: [] });
  const [status, setStatus] = useState<boolean[]>(() => ch.goals.map(() => false));
  const [count, setCount] = useState(0);
  const [hints, setHints] = useState(0);
  const [showSol, setShowSol] = useState(false);
  const [solved, setSolved] = useState(false);
  const [before, setBefore] = useState(false);
  const [replaying, setReplaying] = useState(false);

  useEffect(() => {
    setBefore(!!loadProgress()[id]);
  }, []);

  const evaluate = (s: Session) => {
    const st = ch.goals.map((g) => {
      try {
        return g.check(s, initial.current, history.current);
      } catch {
        return false;
      }
    });
    setStatus(st);
    if (st.every(Boolean) && !solved) {
      setSolved(true);
      saveProgress(id);
      setBefore(true);
    }
  };

  const replay = async () => {
    if (!api.current) return;
    setReplaying(true);
    api.current.reset();
    setCount(0);
    setSolved(false);
    for (const cmd of ch.solution) {
      await new Promise((r) => setTimeout(r, 650));
      api.current.run(cmd);
    }
    setReplaying(false);
  };

  return (
    <section class={`ch not-content${solved ? ' solved' : ''}`} aria-label={`${t(locale, 'ch.challenge')}: ${ch.title[locale]}`}>
      <div class="ch-head">
        <div class="ch-kicker">
          🏁 {t(locale, 'ch.challenge')}
          {before && <span class="ch-badge">✓ {t(locale, 'ch.completedBefore')}</span>}
        </div>
        <h3 class="ch-title">{ch.title[locale]}</h3>
        <p class="ch-desc">{renderInlineCode(ch.desc[locale])}</p>
        <ul class="ch-goals" aria-label={t(locale, 'ch.goals')}>
          {ch.goals.map((g, i) => (
            <li key={i} class={status[i] ? 'ok' : ''}>
              <span class="box" aria-hidden="true">
                {status[i] && (
                  <svg viewBox="0 0 12 12" width="12" height="12">
                    <path d="M2.5 6.2 5 8.6 9.6 3.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                )}
              </span>
              <span>{renderInlineCode(g.label[locale])}</span>
            </li>
          ))}
        </ul>
      </div>
      <Playground
        fixture={ch.fixture}
        locale={locale}
        height={height ?? 380}
        suggestions={ch.suggestions}
        revsetBox={ch.revsetBox}
        locked={replaying}
        onReady={(a) => (api.current = a)}
        onCommand={(s, r, line) => {
          history.current.commands.push({ line, ok: r.ok });
          if (line.trim().startsWith('jj ')) setCount((c) => c + 1);
          evaluate(s);
        }}
        onReset={(s) => {
          history.current = { commands: [] };
          setCount(0);
          setSolved(false);
          evaluate(s);
        }}
      />
      {solved && (
        <div class="ch-solved" role="status">
          <span class="big">🎉</span>
          <div>
            <strong>{t(locale, 'ch.solved')}</strong>
            <small>
              {t(locale, 'ch.solvedSub')} {ch.par ? `(${count} ${t(locale, 'ch.commands')} · ${t(locale, 'ch.par')} ${ch.par})` : ''}
            </small>
          </div>
        </div>
      )}
      {hints > 0 && (
        <div class="ch-hints">
          {ch.hints.slice(0, hints).map((h, i) => (
            <p key={i}>
              💡 <strong>{t(locale, 'ch.hint')} {i + 1}:</strong> {renderInlineCode(h[locale])}
            </p>
          ))}
        </div>
      )}
      {showSol && (
        <pre class="ch-solution">
          {ch.solution.map((c) => (
            <div key={c}>$ {c}</div>
          ))}
        </pre>
      )}
      <div class="ch-actions">
        <button onClick={() => setHints((h) => Math.min(ch.hints.length, h + 1))} disabled={hints >= ch.hints.length}>
          💡 {t(locale, 'ch.nextHint')}
        </button>
        <button onClick={() => setShowSol((v) => !v)}>{showSol ? t(locale, 'ch.hideSolution') : t(locale, 'ch.solution')}</button>
        {showSol && (
          <button class="primary" onClick={replay} disabled={replaying}>
            ▶ {t(locale, 'ch.runSolution')}
          </button>
        )}
        <span class="spacer" />
        <span class="ch-count">
          {count} {t(locale, 'ch.commands')}
          {ch.par ? ` · ${t(locale, 'ch.par')} ${ch.par}` : ''}
        </span>
      </div>
    </section>
  );
}
