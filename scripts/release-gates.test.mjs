// The checks a release makes after its tag is pushed (pnpm package, publish-release), made here as
// well, so a change that would break them fails pnpm verify first (#422).
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NODE_PTY_WIN32_FILES } from './node-pty-files.mjs';
import { allowed, prodPackages } from './notices.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

describe('release gates', () => {
  it('ships the Electron that apps/desktop is built and tested with', () => {
    expect(json('scripts/electron-builder.json').electronVersion).toBe(
      json('apps/desktop/package.json').devDependencies.electron,
    );
  });

  it('finds every file pnpm package checks for in the installed node-pty (#563)', () => {
    // The daemon's own node-pty, the one deploy copies into the installer.
    const require = createRequire(path.join(root, 'packages', 'daemon', 'package.json'));
    const dir = path.dirname(require.resolve('node-pty/package.json'));
    const missing = NODE_PTY_WIN32_FILES.filter((f) => !existsSync(path.join(dir, f)));
    expect(missing).toEqual([]);
  });

  it('allows only the licences the project ships under', () => {
    for (const ok of ['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', '(MPL-2.0 OR Apache-2.0)']) {
      expect([ok, allowed(ok)]).toEqual([ok, true]);
    }
    for (const no of ['GPL-3.0', 'MIT AND GPL-3.0', 'UNKNOWN', 'AGPL-3.0-only']) {
      expect([no, allowed(no)]).toEqual([no, false]);
    }
    // AND needs every part, OR one, and parentheses group them (#481).
    for (const ok of ['MIT AND Apache-2.0', '(MIT AND Apache-2.0) OR GPL-3.0', 'MIT  OR  ISC']) {
      expect([ok, allowed(ok)]).toEqual([ok, true]);
    }
    for (const no of [
      '(MIT OR BSD-2-Clause) AND GPL-3.0',
      'GPL-3.0 AND (MIT OR ISC)',
      '(MIT',
      'MIT)',
      'MIT OR',
      'AND MIT',
      '',
      'GPL-2.0 WITH Classpath-exception-2.0',
      undefined,
    ]) {
      expect([no, allowed(no)]).toEqual([no, false]);
    }
  });

  it('has every production dependency under one of them', { timeout: 60_000 }, () => {
    const refused = prodPackages()
      .filter((p) => !allowed(p.license))
      .map((p) => `${p.name} (${p.license})`);
    expect(refused).toEqual([]);
  });
});
