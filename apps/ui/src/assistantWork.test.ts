import type { FlightInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { assistantBusy, drivingText } from './assistant';

describe('drivingText', () => {
  it('names the step the Assistant is on, once it is known', () => {
    const me = { id: 'me', role: 'assistant' } as FlightInfo;
    expect(drivingText([])).toBe('The Assistant is using the app.');
    expect(drivingText([me])).toBe('The Assistant is using the app.');
    expect(drivingText([{ ...me, work: { doing: 'Clicking in the window' } }])).toBe(
      'The Assistant is using the app: clicking in the window.',
    );
  });
});

describe('assistantBusy', () => {
  const skipped = (more: object) => ({ sent: [], skipped: [{ id: 'me', status: null, ...more }] });
  it('says why a message was not taken, and nothing when it was', () => {
    expect(assistantBusy({ sent: ['me'], skipped: [] })).toBeNull();
    expect(assistantBusy(skipped({ status: 'needs-you' }))).toMatch(/waits on your answer/);
    expect(assistantBusy(skipped({ status: 'starting' }))).toMatch(/still starting/);
    expect(assistantBusy(skipped({ status: 'working' }))).toMatch(/busy/);
    expect(assistantBusy(skipped({ status: 'idle', why: 'a menu is open' }))).toMatch(/a menu/);
  });
});
