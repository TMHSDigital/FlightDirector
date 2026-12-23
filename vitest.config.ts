import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolve workspace packages to their TypeScript source so tests do not need a prior build.
  resolve: { conditions: ['@fd/source'] },
  ssr: { resolve: { conditions: ['@fd/source'] } },
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.{ts,tsx}',
      'scripts/**/*.test.mjs',
    ],
    // Tests that run real git take seconds when several `pnpm verify` runs share the machine, as
    // a mission's members do, so the 5 second default fails them at random.
    // TEMP written out long, so a runner's 8.3 temp folder matches git's paths (#337).
    setupFiles: ['scripts/vitest-setup.ts'],
    testTimeout: 30_000,
    // pnpm coverage only (not part of verify): which source lines the tests reach.
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**', 'apps/*/src/**', 'scripts/**/*.mjs'],
      // The preload is CommonJS (.cts), which the coverage parser cannot read: it printed a parse
      // error on every run (#623). Its surface is checked against preload-api.ts by typecheck.
      exclude: ['**/*.test.*', '**/*.fixture.ts', '**/dist/**', '**/*.cts'],
      reporter: ['text-summary', 'html'],
      reportsDirectory: 'coverage',
    },
    hookTimeout: 30_000,
    // Tests that run real git ignore the machine's global and system git config (signing,
    // hooks, templates), so they behave the same everywhere. The global file does not exist.
    env: {
      GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), 'fd-tests-no-global-gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
    },
  },
});
