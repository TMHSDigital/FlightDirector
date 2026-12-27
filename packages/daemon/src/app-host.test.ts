import { expect, it } from 'vitest';
import { asleepOf, sessionEnding } from './app-host.js';

it('hears that the PC sleeps or is awake, and nothing else as that (#721)', () => {
  expect(asleepOf('{"type":"power","asleep":true}')).toBe(true);
  expect(asleepOf('{"type":"power","asleep":false}')).toBe(false);
  for (const line of ['{"type":"power"}', '{"type":"front","front":true}', '{"power"']) {
    expect(asleepOf(line)).toBeNull();
  }
});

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
