// The brand palette (docs/BRAND.md) is defined once, as variables in styles/base.css. A color of
// the palette written out in another stylesheet drifts from it when the palette changes (#657), so
// none may be.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles');
const read = (file: string) => readFileSync(path.join(styles, file), 'utf8');

/** Each palette color in base.css, by its hex value, with the variable that names it. */
function palette(): Map<string, string> {
  const colors = new Map<string, string>();
  for (const m of read('base.css').matchAll(/^\s+(--[a-z0-9-]+): (#[0-9a-f]{6});/gim)) {
    const [, name, hex] = m;
    if (name && hex && !colors.has(hex.toLowerCase())) colors.set(hex.toLowerCase(), name);
  }
  return colors;
}

describe('the palette', () => {
  it('finds the palette in base.css', () => {
    expect(palette().get('#ff3b30')).toBe('--red');
  });

  it('is never written out in another stylesheet: use its variable', () => {
    const colors = palette();
    const found: string[] = [];
    for (const file of readdirSync(styles).filter((f) => f.endsWith('.css') && f !== 'base.css')) {
      for (const [i, line] of read(file).split('\n').entries()) {
        for (const hex of line.match(/#[0-9a-f]{6}\b/gi) ?? []) {
          const name = colors.get(hex.toLowerCase());
          if (name) found.push(`${file}:${i + 1} ${hex} (use var(${name}))`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
