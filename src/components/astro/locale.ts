import type { AstroGlobal } from 'astro';
import { toLocale, type Locale } from '../../i18n/ui';

export function pageLocale(Astro: AstroGlobal): Locale {
  try {
    return toLocale(Astro.locals.starlightRoute?.locale);
  } catch {
    return 'en';
  }
}
