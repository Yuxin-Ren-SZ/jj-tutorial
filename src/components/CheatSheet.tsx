/** @jsxImportSource preact */
import { useState } from 'preact/hooks';
import { CHEATSHEET } from '../data/cheatsheet';
import { t, toLocale } from '../i18n/ui';

export default function CheatSheet({ locale: loc }: { locale?: string }) {
  const locale = toLocale(loc);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const sections = CHEATSHEET.map((sec) => ({
    ...sec,
    rows: sec.rows.filter((r) => !needle || [r.git, r.jj, r.note[locale], sec.title[locale]].some((x) => x.toLowerCase().includes(needle))),
  })).filter((s) => s.rows.length);
  return (
    <div class="cheat not-content">
      <input type="search" placeholder={t(locale, 'cheat.search')} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} aria-label={t(locale, 'cheat.search')} />
      <table>
        <thead>
          <tr>
            <th>{t(locale, 'cheat.git')}</th>
            <th>{t(locale, 'cheat.jj')}</th>
            <th>{t(locale, 'cheat.notes')}</th>
          </tr>
        </thead>
        <tbody>
          {sections.map((sec) => (
            <>
              <tr class="cat" key={sec.title.en}>
                <td colSpan={3}>{sec.title[locale]}</td>
              </tr>
              {sec.rows.map((r) => (
                <tr key={sec.title.en + r.git + r.jj}>
                  <td>
                    <code>{r.git}</code>
                  </td>
                  <td>
                    <code>{r.jj}</code>
                  </td>
                  <td>{r.note[locale]}</td>
                </tr>
              ))}
            </>
          ))}
          {!sections.length && (
            <tr>
              <td colSpan={3}>{t(locale, 'cheat.none')}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
