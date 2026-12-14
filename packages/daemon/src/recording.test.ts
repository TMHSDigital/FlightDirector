import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecordingService } from './recording.js';
import { Tracer } from './trace.js';

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers({ now: 1_000_000 });
  const floors: (string | null)[] = [];
  const said: string[] = [];
  const trace = {
    setFloor: (level: 'debug' | null) => void floors.push(level),
    info: (_c: string, e: string) => void said.push(e),
  };
  const rec = new RecordingService(trace as never, () => Date.now());
  let changes = 0;
  rec.onChange(() => changes++);
  return { rec, floors, said, changes: () => changes };
}

describe('Record a bug (#521)', () => {
  it('records at Debug for its minutes, then stops by itself and keeps the window', () => {
    const { rec, floors, said, changes } = setup();
    expect(rec.start(15)).toEqual({ active: { since: 1_000_000, until: 1_900_000 }, last: null });
    expect(floors).toEqual(['debug']);
    vi.advanceTimersByTime(15 * 60_000);
    expect(rec.state()).toEqual({ active: null, last: { since: 1_000_000, until: 1_900_000 } });
    expect(floors).toEqual(['debug', null]);
    expect(said).toEqual(['record start', 'record stop']);
    expect(changes()).toBe(2);
  });

  it('stops when asked, and a start while one runs moves only its end', () => {
    const { rec, floors } = setup();
    rec.start(5);
    vi.advanceTimersByTime(60_000);
    expect(rec.start(10).active).toEqual({ since: 1_000_000, until: 1_060_000 + 600_000 });
    vi.advanceTimersByTime(5 * 60_000);
    // The first timer was replaced: still recording.
    expect(rec.state().active).not.toBeNull();
    expect(rec.stop()).toEqual({ active: null, last: { since: 1_000_000, until: 1_360_000 } });
    expect(rec.stop().last?.until).toBe(1_360_000);
    expect(floors).toEqual(['debug', 'debug', null]);
    // Nothing more fires.
    vi.advanceTimersByTime(60 * 60_000);
    expect(floors).toHaveLength(3);
  });

  it('keeps to the minutes the protocol allows', () => {
    const { rec } = setup();
    expect(rec.start(999).active?.until).toBe(1_000_000 + 60 * 60_000);
    expect(rec.start(0).active?.until).toBe(1_000_000 + 60_000);
  });
});

describe('the trace floor', () => {
  it('writes at the floor whatever the setting, and back to the setting without it', () => {
    const t = new Tracer({ dir: null });
    t.setLevel(undefined);
    expect(t.on('debug')).toBe(false);
    t.setFloor('debug');
    expect([t.on('info'), t.on('debug'), t.on('trace')]).toEqual([true, true, false]);
    // The user's own level is not changed by it.
    expect(t.level()).toBe('off');
    t.setLevel({ level: 'trace' });
    expect(t.on('trace')).toBe(true);
    t.setFloor(null);
    t.setLevel(undefined);
    expect(t.on('info')).toBe(false);
  });
});
