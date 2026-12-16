import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDevCwds } from './dev-cwds.js';

describe('parseDevCwds', () => {
  const fallback = 'D:\\FlightDirector';

  it('is empty when unset or blank, so the app opens with no flights', () => {
    expect(parseDevCwds(undefined, fallback, false, path.win32)).toEqual([]);
    expect(parseDevCwds(' ; ', fallback, false, path.win32)).toEqual([]);
  });

  it('is empty in the installed app, whatever the variable says', () => {
    expect(parseDevCwds('D:\\work\\api', fallback, true, path.win32)).toEqual([]);
  });

  it('splits on the Windows delimiter, trims, and keeps spaces inside paths', () => {
    expect(
      parseDevCwds(' C:\\Users\\Jane Doe\\My Repo ; D:\\work\\api ', fallback, false, path.win32),
    ).toEqual(['C:\\Users\\Jane Doe\\My Repo', 'D:\\work\\api']);
  });

  it('normalizes and drops duplicates', () => {
    expect(
      parseDevCwds('D:\\work\\api\\;D:/work/api;D:\\work\\.\\api', fallback, false, path.win32),
    ).toEqual(['D:\\work\\api']);
  });

  it('resolves relative entries against the fallback', () => {
    expect(parseDevCwds('..\\other', fallback, false, path.win32)).toEqual(['D:\\other']);
  });
});
