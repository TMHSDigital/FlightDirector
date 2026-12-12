import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

// FlightDirector.cmd is what users double-click. cmd.exe parses a whole `if (...)` block before
// it runs it, so a stray `)` in an echo inside one breaks every run (#368). With only System32
// on PATH, `where pnpm` fails and the launcher must stop at its own message, nothing earlier.
describe.runIf(process.platform === 'win32')('FlightDirector.cmd', () => {
  it('says how to get pnpm when it is missing', () => {
    const run = spawnSync(
      path.join(system32, 'cmd.exe'),
      ['/d', '/c', path.join(root, 'FlightDirector.cmd')],
      {
        env: { SystemRoot: process.env.SystemRoot, PATH: system32 },
        input: '\r\n',
        encoding: 'utf8',
      },
    );
    const out = `${run.stdout}${run.stderr}`;
    expect(out).not.toMatch(/unexpected at this time/);
    expect(out).toMatch(/pnpm was not found on PATH/);
    expect(out).toMatch(/npm install -g corepack/);
    expect(run.status).toBe(1);
  });

  it('installs from the lockfile on every run, not only when node_modules is missing (#438)', () => {
    const text = readFileSync(path.join(root, 'FlightDirector.cmd'), 'utf8');
    expect(text).toMatch(/^call pnpm install --frozen-lockfile\r?$/m);
    expect(text).not.toMatch(/if not exist node_modules/);
    // Before the build.
    expect(text.indexOf('pnpm install')).toBeLessThan(text.indexOf('pnpm build'));
  });
});
