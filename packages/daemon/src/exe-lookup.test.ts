import { execFile } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lookUpProgramsOnPathOnly } from './exe-lookup.js';

const run = (cwd: string) =>
  new Promise<string>((resolve) => {
    execFile('git', ['--version'], { cwd, windowsHide: true }, (err, stdout) =>
      resolve(err ? 'failed' : stdout.trim()),
    );
  });

describe('lookUpProgramsOnPathOnly', () => {
  const saved = process.env.NoDefaultCurrentDirectoryInExePath;
  let dir = '';
  afterEach(() => {
    if (saved === undefined) delete process.env.NoDefaultCurrentDirectoryInExePath;
    else process.env.NoDefaultCurrentDirectoryInExePath = saved;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('sets the variable in the given environment', () => {
    const env: Record<string, string | undefined> = {};
    lookUpProgramsOnPathOnly(env);
    expect(env.NoDefaultCurrentDirectoryInExePath).toBe('1');
  });

  it.runIf(process.platform === 'win32')(
    'runs git from PATH even when the working folder holds a git.exe',
    async () => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'fd exe lookup '));
      // Any program that is not git: it prints no "git version" line.
      copyFileSync(
        path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'hostname.exe'),
        path.join(dir, 'git.exe'),
      );
      delete process.env.NoDefaultCurrentDirectoryInExePath;
      lookUpProgramsOnPathOnly();
      expect(await run(dir)).toMatch(/^git version /);
    },
  );
});
