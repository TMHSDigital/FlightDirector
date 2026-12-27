import { createRequire } from 'node:module';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

// Built pages load from file:// in Electron. In dev, Vite needs inline scripts for React refresh,
// so the CSP is only added to the production build.
const csp: Plugin = {
  name: 'fd-csp',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content:
          "default-src 'self'; script-src 'self'; worker-src 'self' blob:; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src http://127.0.0.1:* ws://127.0.0.1:*",
      },
      injectTo: 'head-prepend',
    },
  ],
};

// pnpm dev passes a random nonce and reads it back from here before Electron loads this server,
// so another process already listening on the port can never be given the daemon token.
const devNonce: Plugin = {
  name: 'fd-dev-nonce',
  apply: 'serve',
  configureServer(server) {
    const nonce = process.env.FD_DEV_NONCE;
    if (!nonce) return;
    server.middlewares.use('/__fd-dev-nonce', (_req, res) => {
      res.setHeader('Content-Type', 'text/plain');
      res.end(nonce);
    });
  },
};

// Size budgets instead of Vite's single 500 kB warning (issue #9). The entry chunk is React,
// dockview, xterm and its addons, zod with the shared schemas, and the app's own components, all
// needed for the first paint of the board: about 1.45 MB after 1.34.0, and it loads from local disk.
// The Launch, Settings, and Help dialogs are lazy chunks of their own (#635). Monaco is its own lazy chunk (about 3.2 MB) loaded with the first diff or file tab.
// The entry's budget leaves about 50 kB of room for the app to grow (#318); a chunk over its
// budget is a real regression, such as Monaco pulled into the entry.
const ENTRY_BUDGET_KB = 1500;
const LAZY_BUDGET_KB = 4000;
const budgets: Plugin = {
  name: 'fd-chunk-budgets',
  apply: 'build',
  generateBundle(_options, bundle) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk') continue;
      const kb = Buffer.byteLength(chunk.code) / 1024;
      const budget = chunk.isEntry ? ENTRY_BUDGET_KB : LAZY_BUDGET_KB;
      // An error, not a warning: a warning passes the build and verify, and went unseen (#635).
      if (kb > budget) {
        this.error(`${chunk.fileName} is ${Math.round(kb)} kB, over its ${budget} kB budget`);
      }
    }
  },
};

// Monaco's package exports only expose .js files, so its icon font CSS is reached by file path.
// Its CommonJS entry is min/vs/index.js, two folders below the package root.
const monacoRoot = path.resolve(
  path.dirname(createRequire(import.meta.url).resolve('monaco-editor')),
  '../..',
);
const codiconCss = path.join(monacoRoot, 'esm/vs/base/browser/ui/codicons/codicon/codicon.css');

export default defineConfig({
  base: './',
  plugins: [react(), csp, budgets, devNonce],
  resolve: {
    conditions: ['@fd/source', ...defaultClientConditions],
    alias: { 'monaco-codicon.css': codiconCss },
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  // The budgets plugin above checks chunk sizes instead.
  // Assets ship as files, never inlined as data: URLs, which the CSP above does not allow for
  // images (the brand mark would silently not show in the packaged app).
  build: { chunkSizeWarningLimit: LAZY_BUDGET_KB, assetsInlineLimit: 0 },
});
