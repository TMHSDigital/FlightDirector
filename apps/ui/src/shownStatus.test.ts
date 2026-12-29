import { FlightStatus } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { shownStatus } from './shownStatus';

describe('shownStatus (#731)', () => {
  it('shows a run that ended on an error as stopped, seen or not', () => {
    expect(shownStatus({ status: 'done', turnError: 'Usage limit reached' })).toBe('stopped');
    expect(shownStatus({ status: 'idle', turnError: 'Usage limit reached' })).toBe('stopped');
  });

  it('leaves every other flight as the daemon has it', () => {
    for (const status of FlightStatus.options) {
      expect(shownStatus({ status })).toBe(status);
      if (status !== 'done' && status !== 'idle') {
        expect(shownStatus({ status, turnError: 'x' })).toBe(status);
      }
    }
  });
});
