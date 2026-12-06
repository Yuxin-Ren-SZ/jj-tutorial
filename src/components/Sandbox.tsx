/** @jsxImportSource preact */
import { useState } from 'preact/hooks';
import { FIXTURES } from '../engine/fixtures';
import { toLocale } from '../i18n/ui';
import Playground from './Playground';

const LABELS: Record<string, { en: string; 'zh-cn': string }> = {
  empty: { en: 'Empty repo', 'zh-cn': '空仓库' },
  linear: { en: 'Three commits in a line', 'zh-cn': '一条线上的三个提交' },
  typo: { en: 'Stack with a typo', 'zh-cn': '带拼写错误的提交栈' },
  mixed: { en: 'One mixed commit', 'zh-cn': '一个混杂的提交' },
  stack: { en: 'Stack in the wrong order', 'zh-cn': '顺序错误的提交栈' },
  diverged: { en: 'Two diverging branches', 'zh-cn': '两个分叉的分支' },
  remote: { en: 'Clone with a remote (origin)', 'zh-cn': '带远程仓库 (origin) 的克隆' },
};

export default function Sandbox({ locale: loc }: { locale?: string }) {
  const locale = toLocale(loc);
  const [fixture, setFixture] = useState(() => {
    if (typeof location !== 'undefined') {
      const m = location.hash.match(/fixture=(\w+)/);
      if (m && m[1] in FIXTURES) return m[1];
    }
    return 'linear';
  });
  return (
    <div class="sandbox not-content">
      <label class="sandbox-pick">
        {locale === 'zh-cn' ? '起始仓库：' : 'Starting repo: '}
        <select
          value={fixture}
          onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value;
            setFixture(v);
            history.replaceState(null, '', `#fixture=${v}`);
          }}
        >
          {Object.keys(FIXTURES).map((k) => (
            <option value={k} key={k}>
              {LABELS[k]?.[locale] ?? k}
            </option>
          ))}
        </select>
      </label>
      <Playground key={fixture} fixture={fixture} locale={locale} height={560} revsetBox suggestions={['jj log', 'jj st', 'jj log -r "all()"', 'jj op log', 'jj undo']} />
    </div>
  );
}
