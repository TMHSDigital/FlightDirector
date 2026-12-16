import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkFilters, formatLine, logsDir, matches, parseArgs, sinceMs } from './logs.mjs';

// Local time: the timeline prints the PC's own (#454).
const line = (over = {}) => ({
  t: new Date(2026, 11, 10, 9, 30, 15, 120).getTime(),
  seq: 4,
  lvl: 'info',
  proc: 'daemon',
  c: 'flights',
  e: 'status',
  id: { flightId: 'f1', missionId: 'm1' },
  d: { from: 'working', to: 'done' },
  ...over,
});

describe('pnpm logs', () => {
  it('reads its filters from the command line', () => {
    expect(
      parseArgs([
        '--flight',
        'f1',
        '--c',
        'flights',
        '--since',
        '10m',
        '--run',
        'all',
        '--level',
        'debug',
      ]),
    ).toEqual({ flight: 'f1', c: 'flights', since: '10m', run: 'all', level: 'debug' });
    expect(parseArgs([])).toEqual({});
  });

  it('keeps the lines for a flight, a mission, any id, a component, and from a time', () => {
    expect(matches(line(), { flight: 'f1' })).toBe(true);
    expect(matches(line(), { flight: 'f2' })).toBe(false);
    expect(matches(line(), { mission: 'm1' })).toBe(true);
    expect(matches(line(), { id: 'm1' })).toBe(true);
    expect(matches(line(), { id: 'zz' })).toBe(false);
    expect(matches(line(), { c: 'flights' })).toBe(true);
    expect(matches(line(), { c: 'ws' })).toBe(false);
    expect(matches(line({ lvl: 'debug' }), { level: 'info' })).toBe(false);
    expect(matches(line({ lvl: 'info' }), { level: 'debug' })).toBe(true);
    const now = new Date(2026, 11, 10, 9, 40).getTime();
    expect(matches(line(), { since: '5m' }, now)).toBe(false);
    expect(matches(line(), { since: '15m' }, now)).toBe(true);
  });

  it('reads a time as minutes or hours ago, or as a date', () => {
    const now = Date.UTC(2026, 11, 10, 12);
    expect(sinceMs('10m', now)).toBe(now - 10 * 60_000);
    expect(sinceMs('2h', now)).toBe(now - 2 * 3_600_000);
    expect(sinceMs('2026-12-10T09:00:00Z', now)).toBe(Date.UTC(2026, 11, 10, 9));
  });

  it('reads a time with no zone as the local time it prints (#454)', () => {
    // The line printed as 09:30:15.120 is from a --since of 09:30 that day, and not from 09:31.
    expect(matches(line(), { since: '2026-12-10T09:30' })).toBe(true);
    expect(matches(line(), { since: '2026-12-10T09:31' })).toBe(false);
  });

  it('says so for a --level or --since it cannot read, and takes a level in any case (#454)', () => {
    expect(checkFilters({ level: 'Debug', c: 'ws' })).toEqual({
      filters: { level: 'debug', c: 'ws' },
    });
    expect(checkFilters({ level: 'warn' }).error).toBe(
      '--level must be info, debug, trace; got "warn".',
    );
    expect(checkFilters({ since: 'yesterday' }).error).toMatch(/^--since must be like 10m/);
    expect(checkFilters({ since: '10m' })).toEqual({ filters: { since: '10m' } });
  });

  it('prints one line per event, a timeline', () => {
    expect(formatLine(line())).toBe(
      '09:30:15.120 info  daemon   flights status flightId=f1 missionId=m1 {"from":"working","to":"done"}',
    );
    expect(formatLine(line({ proc: 'renderer', at: 5, id: undefined, d: undefined }))).toBe(
      '09:30:15.120 info  renderer flights status',
    );
  });

  it('reads the dev profile only for a name the app would take', () => {
    const appData = 'C:\\Users\\Jane Doe\\AppData\\Roaming';
    const at = (profile) => logsDir({}, { APPDATA: appData, FD_PROFILE: profile });
    expect(at(undefined)).toBe(path.join(appData, 'FlightDirector', 'logs'));
    expect(at('dev')).toBe(path.join(appData, 'FlightDirector-dev', 'logs'));
    expect(at('..\\other')).toBe(path.join(appData, 'FlightDirector', 'logs'));
    expect(logsDir({ dir: 'D:\\logs' }, { FD_PROFILE: 'dev' })).toBe('D:\\logs');
  });
});
