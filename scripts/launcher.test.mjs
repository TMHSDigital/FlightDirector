import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const launcher = path.join(root, 'FlightDirector.cmd');

// FlightDirector.cmd is what users double-click. cmd.exe parses a whole `if (...)` block before
// it runs it, so a stray `)` in an echo inside one breaks every run (#368). With only System32
// on PATH, `where pnpm` fails and the launcher must stop at its own message, nothing earlier.
describe.runIf(process.platform === 'win32')('FlightDirector.cmd', () => {
  it('says how to get pnpm when it is missing', () => {
    const run = spawnSync(path.join(system32, 'cmd.exe'), ['/d', '/c', launcher], {
      env: { SystemRoot: process.env.SystemRoot, PATH: system32 },
      input: '\r\n',
      encoding: 'utf8',
    });
    const out = `${run.stdout}${run.stderr}`;
    expect(out).not.toMatch(/unexpected at this time/);
    expect(out).toMatch(/pnpm was not found on PATH/);
    expect(out).toMatch(/npm install -g corepack/);
    expect(run.status).toBe(1);
  });

  // A pull can change pnpm-lock.yaml while node_modules is still there, so the launcher installs
  // before every build, not only on the first run (#438). A stand-in pnpm records its calls and
  // fails the build, so the launcher stops at its own message and never starts the app.
  it('installs from the lockfile before building, even when node_modules exists', () => {
    expect(existsSync(path.join(root, 'node_modules'))).toBe(true);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fd-launcher-'));
    try {
      const calls = path.join(dir, 'calls.txt');
      writeFileSync(
        path.join(dir, 'pnpm.cmd'),
        [
          '@echo off',
          'echo %*>>"%FD_PNPM_CALLS%"',
          'if "%1"=="build" exit /b 1',
          'exit /b 0',
          '',
        ].join('\r\n'),
      );
      const run = spawnSync(path.join(system32, 'cmd.exe'), ['/d', '/c', launcher], {
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: `${dir};${system32}`,
          PATHEXT: '.COM;.EXE;.BAT;.CMD',
          TEMP: dir,
          FD_PNPM_CALLS: calls,
        },
        input: '\r\n',
        encoding: 'utf8',
      });
      const out = `${run.stdout}${run.stderr}`;
      expect(out).toMatch(/FlightDirector could not be built/);
      expect(readFileSync(calls, 'utf8').trim().split(/\r?\n/)).toEqual([
        'install --frozen-lockfile',
        'build',
      ]);
      expect(run.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The Windows tests above run only on Windows. This one keeps the same rule anywhere: the install
// is not skipped because node_modules is there (#438).
describe('FlightDirector.cmd source', () => {
  it('does not skip the install when node_modules exists', () => {
    const lines = readFileSync(launcher, 'utf8').split(/\r?\n/);
    expect(lines.some((line) => /^\s*if\s+not\s+exist\s+node_modules\b/i.test(line))).toBe(false);
    const install = lines.findIndex(
      (line) => line.trim() === 'call pnpm install --frozen-lockfile',
    );
    const build = lines.findIndex((line) => line.trim().startsWith('call pnpm build'));
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(build);
  });
});
