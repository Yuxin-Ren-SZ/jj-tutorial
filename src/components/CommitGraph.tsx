/** @jsxImportSource preact */
import { useEffect, useRef, useState } from 'preact/hooks';
import { LANE, PAD, ROW, type GNode, type GraphModel } from '../viz/model';
import { t, type Locale } from '../i18n/ui';

interface Props {
  model: GraphModel;
  locale: Locale;
  showCommitIds?: boolean;
  onPick?: (changeIdPrefix: string) => void;
  /** Bumps on every repo change to trigger edge fade-in. */
  version: number;
}

interface Ghost extends GNode {
  ghostUntil: number;
}

/** Remember the previous commit id of each node key to flash rewrites. */
function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value;
  });
  return ref.current;
}

export default function CommitGraph({ model, locale, showCommitIds, onPick, version }: Props) {
  const prev = usePrevious(model);
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  const [hover, setHover] = useState<string | null>(null);

  // Nodes that disappeared fade out at their old position.
  useEffect(() => {
    if (!prev) return;
    const nowKeys = new Set(model.nodes.map((n) => n.key));
    const gone = prev.nodes.filter((n) => !nowKeys.has(n.key));
    if (!gone.length) return;
    const until = Date.now() + 600;
    setGhosts((g) => [...g.filter((x) => x.ghostUntil > Date.now()), ...gone.map((n) => ({ ...n, ghostUntil: until }))]);
    const timer = setTimeout(() => setGhosts((g) => g.filter((x) => x.ghostUntil > Date.now())), 650);
    return () => clearTimeout(timer);
  }, [model]);

  const prevById = new Map((prev?.nodes ?? []).map((n) => [n.key, n]));
  const graphW = PAD * 2 + Math.max(0, model.lanes - 1) * LANE;
  const labelX = graphW + 6;
  const height = Math.max(model.height, ...ghosts.map((g) => g.y + ROW / 2));
  const hovered = model.nodes.find((n) => n.key === hover);

  return (
    <div class="cg" style={{ height: `${height}px` }}>
      <svg class="cg-edges" key={version} width={graphW} height={height} aria-hidden="true">
        {model.edges.map((e) => (
          <path key={e.key} d={e.d} class={`cg-edge lane-${e.lane % 6}${e.elided ? ' elided' : ''}`} />
        ))}
      </svg>
      {ghosts.map((n) => (
        <div key={'ghost-' + n.key + n.ghostUntil} class="cg-row ghost" style={{ transform: `translate(0, ${n.y - ROW / 2}px)` }}>
          <span class={nodeClass(n)} style={{ left: `${n.x}px` }} />
          <div class="cg-label" style={{ left: `${labelX}px` }}>
            <span class="cg-change">{n.changeId.slice(0, 8)}</span> <span class="cg-desc">{n.desc || t(locale, 'pg.legend.mutable')}</span>
          </div>
        </div>
      ))}
      {model.nodes.map((n) => {
        const before = prevById.get(n.key);
        const isNew = prev && !before;
        const rewritten = before && before.commitId !== n.commitId;
        return (
          <div
            key={n.key}
            class={`cg-row${isNew ? ' enter' : ''}${rewritten ? ' rewritten' : ''}${n.matched ? '' : ' dim'}${hover === n.key ? ' hover' : ''}`}
            style={{ transform: `translate(0, ${n.y - ROW / 2}px)` }}
            onMouseEnter={() => setHover(n.key)}
            onMouseLeave={() => setHover((h) => (h === n.key ? null : h))}
            onClick={() => onPick?.(n.root ? 'root()' : n.changeId.slice(0, Math.max(n.changePrefix, 4)))}
            title={n.root ? 'root()' : undefined}
          >
            <span class={nodeClass(n)} style={{ left: `${n.x}px` }} key={rewritten ? n.commitId : 'n'}>
              {n.wc ? '@' : n.immutable ? '' : n.conflict ? '×' : ''}
            </span>
            <div class="cg-label" style={{ left: `${labelX}px` }}>
              <span class="cg-change">
                <b>{n.changeId.slice(0, n.changePrefix)}</b>
                {n.changeId.slice(n.changePrefix, 8)}
              </span>
              {showCommitIds && (
                <span class="cg-commit" key={n.commitId}>
                  <b>{n.commitId.slice(0, n.commitPrefix)}</b>
                  {n.commitId.slice(n.commitPrefix, 8)}
                </span>
              )}
              {n.bookmarks.map((b) => (
                <span class={`cg-bookmark${b.includes('@') ? ' remote' : ''}${b.endsWith('*') ? ' ahead' : ''}`} key={b}>
                  {b}
                </span>
              ))}
              {n.root ? (
                <span class="cg-root">root()</span>
              ) : (
                <>
                  {n.conflict && <span class="cg-tag conflict">conflict</span>}
                  {n.empty && <span class="cg-tag empty">empty</span>}
                  <span class={`cg-desc${n.desc ? '' : ' none'}`}>{n.desc || '(no description set)'}</span>
                </>
              )}
              {n.pending && <span class="cg-pending">✎ {t(locale, 'pg.pending')}</span>}
            </div>
          </div>
        );
      })}
      {hovered && !hovered.root && (
        <div class="cg-tip" style={{ top: `${hovered.y + ROW / 2 - 4}px`, left: `${labelX}px` }}>
          <div>
            <span class="k">change</span> <code>{hovered.changeId.slice(0, 12)}</code>
          </div>
          <div>
            <span class="k">commit</span> <code>{hovered.commitId.slice(0, 12)}</code>
          </div>
          <div>
            <span class="k">{t(locale, 'pg.author')}</span> {hovered.author}
          </div>
          <div>
            <span class="k">{t(locale, 'pg.parents')}</span> {hovered.parents.join(', ')}
          </div>
          {hovered.files.length > 0 && (
            <div class="files">
              {hovered.files.map((f) => (
                <div key={f.path}>
                  <span class={`st st-${f.status}`}>{f.status}</span> {f.path}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function nodeClass(n: GNode): string {
  return `cg-node${n.wc ? ' wc' : ''}${n.immutable ? ' immutable' : ''}${n.conflict ? ' conflict' : ''}${n.pending ? ' pending' : ''}`;
}
