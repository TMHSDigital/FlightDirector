import { expect, it } from 'vitest';
import { sessionEnding } from './app-host.js';

it('hears that Windows signs the user out, and nothing else as that (#713)', () => {
  expect(sessionEnding('{"type":"session-ending"}')).toBe(true);
  for (const line of [
    '{"type":"stopping","why":"quit"}',
    '"session-ending"',
    '{"session-ending"',
  ]) {
    expect(sessionEnding(line)).toBe(false);
  }
});
