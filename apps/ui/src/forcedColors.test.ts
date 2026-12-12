import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FlightStatus } from '@fd/shared';
import { describe, expect, it } from 'vitest';

// styles.css imports one file per part of the app (#330): read them all, in that order.
const css = readFileSync(path.join(import.meta.dirname, 'styles.css'), 'utf8').replace(
  /@import ["']([^"']+)["'];/g,
  (_, file: string) => readFileSync(path.join(import.meta.dirname, file), 'utf8'),
);

// Windows Contrast themes drop the backgrounds and shadows a status dot is drawn with (#348).
describe('status dots in forced colors', () => {
  const start = css.indexOf('@media (forced-colors: active)');
  const block = css.slice(start, css.indexOf('\n}\n', start));

  it('are drawn with the theme colors, not left to the browser', () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toMatch(/\.status-dot \{[^}]*forced-color-adjust: none/);
  });

  it('give every status but working (the plain filled dot) its own look', () => {
    for (const status of FlightStatus.options.filter((s) => s !== 'working')) {
      expect(block, status).toContain(`.status-${status} {`);
    }
    // Needs you is the one in the highlight color.
    expect(block).toMatch(/\.status-needs-you \{[^}]*Highlight/);
  });
});
