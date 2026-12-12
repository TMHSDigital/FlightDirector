// The checks a release makes after its tag is pushed (pnpm package, publish-release), made here as
// well, so a change that would break them fails pnpm verify first (#422).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { allowed, prodPackages } from './notices.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

describe('release gates', () => {
  it('ships the Electron that apps/desktop is built and tested with', () => {
    expect(json('scripts/electron-builder.json').electronVersion).toBe(
      json('apps/desktop/package.json').devDependencies.electron,
    );
  });

  it('allows only the licences the project ships under', () => {
    for (const ok of ['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', '(MPL-2.0 OR Apache-2.0)']) {
      expect([ok, allowed(ok)]).toEqual([ok, true]);
    }
    for (const no of ['GPL-3.0', 'MIT AND GPL-3.0', 'UNKNOWN', 'AGPL-3.0-only']) {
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
