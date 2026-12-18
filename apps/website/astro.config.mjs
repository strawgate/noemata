// @ts-check
import { unified } from '@astrojs/markdown-remark';
import starlight from '@astrojs/starlight';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { noemataDarkTheme } from './src/lib/noemata_code_theme.ts';
import { rehypeWrapTables } from './src/lib/rehype_wrap_tables.ts';
import { remarkRewriteMdLinks } from './src/lib/remark_rewrite_md_links.ts';
import { requireStarfieldNotice } from './src/lib/require_starfield_notice.ts';

// Static marketing site for noemata.sh. Default static output (no adapter) —
// `astro build` emits a plain `dist/` that Cloudflare Pages serves from the CDN.
// Tailwind v4 runs through its Vite plugin, which also processes Starlight's
// customCss.
//
// Marketing routes (`/`, `/blog`) are file-based pages and take precedence over
// Starlight's injected `/[...slug]` routes; Starlight only owns `/docs/*` (its
// content ids are all `docs/…`).

// https://astro.build/config
export default defineConfig({
  site: 'https://noemata.sh',
  vite: {
    plugins: [tailwindcss()],
    // Preserve the MIT notice in the starfield's `/*!` comment. The integration
    // below fails the build if the emitted script does not contain the notice.
    build: { rolldownOptions: { output: { comments: { legal: true } } } },
  },
  markdown: {
    // Rewrite relative `.md` links (authored for the raw source / agent pack) to
    // their rendered routes so the site doesn't 404 on them, and wrap tables so
    // wide tables scroll inside a framed container instead of overflowing.
    processor: unified({
      remarkPlugins: [remarkRewriteMdLinks],
      rehypePlugins: [rehypeWrapTables],
    }),
  },
  integrations: [
    requireStarfieldNotice(),
    starlight({
      title: 'Noemata',
      customCss: ['./src/styles/starlight.css'],
      // Dark-only brand code theme with sharp corners, shared by `/docs` and `/blog`.
      expressiveCode: {
        themes: [noemataDarkTheme],
        styleOverrides: {
          borderRadius: '0',
          borderColor: 'rgb(255 255 255 / 0.1)',
          codeBackground: 'rgb(0 0 0 / 0.25)',
          codeFontFamily: 'var(--font-mono)',
          codeFontSize: '0.8125rem',
          codeLineHeight: '1.65',
          codePaddingBlock: '0.875rem',
          codePaddingInline: '1rem',
          uiFontFamily: 'var(--font-mono)',
          frames: {
            frameBoxShadowCssValue: 'none',
            editorBackground: 'rgb(0 0 0 / 0.25)',
            terminalBackground: 'rgb(0 0 0 / 0.25)',
            editorTabBarBackground: 'rgb(255 255 255 / 0.04)',
            terminalTitlebarBackground: 'rgb(255 255 255 / 0.04)',
            editorTabBarBorderBottomColor: 'rgb(255 255 255 / 0.1)',
            terminalTitlebarBorderBottomColor: 'rgb(255 255 255 / 0.1)',
            inlineButtonForeground: '#e5e5e5',
            inlineButtonBackground: '#e5e5e5',
            inlineButtonBorder: 'rgb(255 255 255 / 0.2)',
            tooltipSuccessBackground: '#158744',
            tooltipSuccessForeground: '#ffffff',
          },
        },
      },
      components: {
        Head: './src/components/starlight/Head.astro',
        Header: './src/components/starlight/Header.astro',
        ThemeProvider: './src/components/starlight/ThemeProvider.astro',
        ThemeSelect: './src/components/starlight/ThemeSelect.astro',
      },
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/noematahq/noemata' }],
      sidebar: [
        { label: 'What is Noemata?', link: '/docs/' },
        {
          label: 'Getting started',
          items: [
            { label: 'Overview', link: '/docs/getting-started/' },
            { label: 'Quickstart', link: '/docs/getting-started/quickstart/' },
            { label: 'Run the demo', link: '/docs/getting-started/demo/' },
          ],
        },
        {
          label: 'Frames',
          items: [
            { label: 'Overview', link: '/docs/frames/' },
            { label: 'Views', link: '/docs/frames/views/' },
            { label: 'Measures', link: '/docs/frames/measures/' },
          ],
        },
        {
          label: 'Pages',
          items: [
            { label: 'Overview', link: '/docs/pages/' },
            { label: 'Designing pages', link: '/docs/pages/designing-pages/' },
            {
              label: 'Blocks',
              items: [
                { label: 'Overview', link: '/docs/pages/blocks/' },
                {
                  label: 'Layout & containers',
                  link: '/docs/pages/blocks/layout-and-containers/',
                },
                { label: 'Visualization', link: '/docs/pages/blocks/visualization/' },
                {
                  label: 'Inputs & controls',
                  link: '/docs/pages/blocks/inputs-and-controls/',
                },
                {
                  label: 'Content & media',
                  link: '/docs/pages/blocks/content-and-media/',
                },
                {
                  label: 'Composition & reuse',
                  link: '/docs/pages/blocks/composition-and-reuse/',
                },
                { label: 'Control flow', link: '/docs/pages/blocks/control-flow/' },
              ],
            },
            {
              label: 'Expressions',
              items: [
                { label: 'Overview', link: '/docs/pages/expressions/' },
                { label: 'Queries', link: '/docs/pages/expressions/queries/' },
                {
                  label: 'State & context',
                  link: '/docs/pages/expressions/state-and-context/',
                },
                { label: 'Transforms', link: '/docs/pages/expressions/transforms/' },
                {
                  label: 'Combinators & templates',
                  link: '/docs/pages/expressions/combinators-and-templates/',
                },
                { label: 'Composition', link: '/docs/pages/expressions/composition/' },
              ],
            },
            { label: 'Templates & context', link: '/docs/pages/templates/' },
            { label: 'Notebooks', link: '/docs/pages/notebooks/' },
          ],
        },
        {
          label: 'Alerts & workflows',
          items: [
            { label: 'Overview', link: '/docs/workflows/' },
            { label: 'Authoring workflows', link: '/docs/workflows/authoring/' },
            {
              label: 'Set up and test connectors',
              link: '/docs/workflows/test-connectors/',
            },
            {
              label: 'Manage credentials',
              link: '/docs/workflows/manage-credentials/',
            },
            {
              label: 'Schedules & windows',
              link: '/docs/workflows/schedules-and-windows/',
            },
            {
              label: 'Operating workflows',
              link: '/docs/workflows/operations/',
            },
          ],
        },
        {
          label: 'Integrations',
          items: [
            { label: 'Overview', link: '/docs/integrations/' },
            { label: 'OpenTelemetry', link: '/docs/integrations/opentelemetry/' },
            { label: 'Claude Code', link: '/docs/integrations/claude_code/' },
            { label: 'Codex', link: '/docs/integrations/codex/' },
            { label: 'OTel Collector', link: '/docs/integrations/otel_collector/' },
            { label: 'Vitest', link: '/docs/integrations/vitest/' },
            { label: 'Noemata', link: '/docs/integrations/noemata/' },
          ],
        },
        {
          label: 'Accelerators',
          items: [
            { label: 'Overview', link: '/docs/accelerators/' },
            { label: 'Database resources', link: '/docs/accelerators/database-resources/' },
          ],
        },
        {
          label: 'Using agents',
          items: [
            { label: 'Overview', link: '/docs/agents/' },
            {
              label: 'Verification & debugging',
              link: '/docs/agents/verification-and-debugging/',
            },
          ],
        },
        {
          label: 'Workspace',
          items: [
            { label: 'Overview', link: '/docs/workspace/' },
            { label: 'Projects', link: '/docs/workspace/projects/' },
            { label: 'Storage modes', link: '/docs/workspace/storage-modes/' },
            {
              label: 'Ownership, overlays & git',
              link: '/docs/workspace/ownership-and-git/',
            },
            {
              label: 'Publishing & fetching',
              link: '/docs/workspace/publishing-and-fetching/',
            },
            { label: 'Resolving conflicts', link: '/docs/workspace/resolving-conflicts/' },
            { label: 'Upgrading workspaces', link: '/docs/workspace/upgrading/' },
          ],
        },
        {
          label: 'Connect your data',
          items: [
            { label: 'Overview', link: '/docs/connect-data/' },
            { label: 'Connect a database', link: '/docs/connect-data/connect-a-database/' },
            { label: 'Send telemetry', link: '/docs/connect-data/send-telemetry/' },
            { label: 'Collect profiles', link: '/docs/connect-data/collect-profiles/' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Overview', link: '/docs/reference/' },
            { label: 'CLI commands', link: '/docs/reference/cli-commands/' },
            { label: 'Project config (noemata.json)', link: '/docs/reference/project-config/' },
            { label: 'Frame, view & page schema', link: '/docs/reference/frame-schema/' },
            { label: 'Block reference', link: '/docs/reference/block-reference/' },
            { label: 'Expression reference', link: '/docs/reference/expression-reference/' },
            { label: 'Record conventions', link: '/docs/reference/record-conventions/' },
          ],
        },
      ],
    }),
  ],
});
