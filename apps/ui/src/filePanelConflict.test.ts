// FilePanel runs Monaco, which a unit test cannot: the line that ends a conflict once the file on
// disk is back at the editor's base is pinned here, in the source (#499).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const panel = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'FilePanel.tsx'),
  'utf8',
);

describe('FilePanel (#499)', () => {
  it('clears a conflict when the file on disk is back at the base', () => {
    const at = panel.indexOf("if ('unchanged' in file) {");
    expect(at).toBeGreaterThan(-1);
    const branch = panel.slice(at, panel.indexOf('return;', at));
    expect(branch).toContain('setConflict(null);');
  });
});
