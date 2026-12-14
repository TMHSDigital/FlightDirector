import { describe, expect, it } from 'vitest';
import { HookTimes, LATE_HOOK_MS, MAX_SLOWEST, SLOW_HOOK_MS } from './hook-timing.js';

describe('slow hook answers (#522)', () => {
  const ids = { flightId: 'f1', tool: 'Edit' };

  it('counts only answers past the slow mark, and never a permission held for the user', () => {
    const times = new HookTimes(() => {});
    times.record('PreToolUse', SLOW_HOOK_MS, ids);
    times.record('PermissionRequest', 300_000, ids);
    expect(times.summary()).toEqual({ slow: 0, slowest: [] });
    times.record('PreToolUse', SLOW_HOOK_MS + 1.4, ids);
    expect(times.summary()).toEqual({ slow: 1, slowest: [{ event: 'PreToolUse', ms: 501 }] });
  });

  it(`keeps the ${MAX_SLOWEST} slowest, slowest first`, () => {
    const times = new HookTimes(() => {});
    for (const ms of [600, 900, 700, 1500, 800, 1000, 650]) times.record('Stop', ms, ids);
    expect(times.summary().slow).toBe(7);
    expect(times.summary().slowest.map((h) => h.ms)).toEqual([1500, 1000, 900, 800, 700]);
  });

  it('says in daemon.log, once per event, that Claude Code went on without a late answer', () => {
    const lines: string[] = [];
    const times = new HookTimes((line) => lines.push(line));
    times.record('PreToolUse', LATE_HOOK_MS + 400, ids);
    times.record('PreToolUse', LATE_HOOK_MS + 900, ids);
    times.record('PostToolUse', LATE_HOOK_MS - 1, ids);
    times.record('Stop', LATE_HOOK_MS + 1, ids);
    expect(lines).toEqual([
      'daemon: hook PreToolUse answered after 2400 ms: Claude Code went on without it (said once per event this run)',
      'daemon: hook Stop answered after 2001 ms: Claude Code went on without it (said once per event this run)',
    ]);
    // Event and time only: no flight, tool, or input in what is logged.
    expect(lines.join('\n')).not.toMatch(/f1|Edit/);
  });
});
