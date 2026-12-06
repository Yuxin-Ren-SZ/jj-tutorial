// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import preact from '@astrojs/preact';

// GitHub Pages: set SITE / BASE in CI (see .github/workflows/deploy.yml).
const site = process.env.SITE ?? 'https://example.github.io';
const base = process.env.BASE ?? '/';

export default defineConfig({
  site,
  base,
  integrations: [
    starlight({
      title: { en: 'Learn jj', 'zh-CN': '学习 jj' },
      description: 'An interactive tutorial for the Jujutsu (jj) version control system.',
      defaultLocale: 'root',
      locales: {
        root: { label: 'English', lang: 'en' },
        'zh-cn': { label: '简体中文', lang: 'zh-CN' },
      },
      customCss: ['./src/styles/custom.css'],
      components: { Sidebar: './src/components/astro/Sidebar.astro' },
      sidebar: [
        {
          label: 'Basics',
          translations: { 'zh-CN': '基础' },
          items: [
            { slug: 'lessons/01-mental-model' },
            { slug: 'lessons/02-getting-started' },
            { slug: 'lessons/03-change-ids' },
            { slug: 'lessons/04-editing-history' },
          ],
        },
        {
          label: 'Working with others',
          translations: { 'zh-CN': '协作' },
          items: [
            { slug: 'lessons/05-branches-and-rebase' },
            { slug: 'lessons/06-bookmarks-and-remotes' },
            { slug: 'lessons/07-conflicts' },
          ],
        },
        {
          label: 'Power tools',
          translations: { 'zh-CN': '进阶工具' },
          items: [
            { slug: 'lessons/08-undo' },
            { slug: 'lessons/09-revsets' },
            { slug: 'lessons/10-workflows' },
          ],
        },
        {
          label: 'Reference',
          translations: { 'zh-CN': '参考' },
          items: [{ slug: 'git-cheat-sheet' }, { slug: 'sandbox' }, { slug: 'references' }],
        },
      ],
    }),
    preact(),
  ],
});
