// The shipped app opens no port of its own: window control for the Assistant travels on the
// daemon's stdio, and Electron main neither listens nor opens a DevTools port (docs/SPEC.md,
// Assistant). The demo harness passes its own DevTools switch on its command line; nothing in
// the app's source does.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = path.dirname(fileURLToPath(import.meta.url));

describe('Electron main', () => {
  it('opens no listening socket and no DevTools port', () => {
    const forbidden = [
      // Asking whether one was given is no opening.
      /(?<!hasSwitch\(')remote-debugging-(port|pipe)/,
      /createServer\s*\(/,
      /\.listen\s*\(/,
      /debugger\.attach\s*\(/,
      /new\s+WebSocketServer/,
    ];
    const files = readdirSync(dir).filter(
      (f) => /\.c?ts$/.test(f) && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'),
    );
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const text = readFileSync(path.join(dir, file), 'utf8');
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${file} matches ${pattern}`).toBe(false);
      }
    }
  });
});
