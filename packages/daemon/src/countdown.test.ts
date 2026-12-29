import type { FlightInfo, HookPayload, PromptWait } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchAllow, watchCountdown } from './countdown.js';
import { type HookAnswer, type Lapse, PermissionDesk } from './permissions.js';

const F = { id: 'f1', name: 'api' } as unknown as FlightInfo;
const MIN = 60_000;
const asks = (command: string, more: Partial<HookPayload> = {}): HookPayload => ({
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command },
  permission_mode: 'auto',
  ...more,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A flight whose terminal shows its first waiting call's prompt, which counts down as told. */
function setup(wait: PromptWait | undefined, { takesKey = true, cut = false } = {}) {
  const desk = new PermissionDesk();
  const lapses: Lapse[] = [];
  const keys: string[] = [];
  const answers: HookAnswer[] = [];
  let endsAt: number | null = null;
  let typedAt = -1;
  let gone = false;
  let open = true;
  desk.onLapse((l) => lapses.push(l));
  const registry = {
    countdown: () =>
      endsAt === null || Date.now() >= endsAt ? (cut ? 'cut' : null) : endsAt - Date.now(),
    stopCountdown: (id: string) => {
      keys.push(id);
      if (takesKey) endsAt = null;
    },
    typedSince: (_id: string, at: number) => typedAt >= at,
    promptGone: () => gone,
    promptOpen: () => open,
    permissionAnswered: vi.fn(),
    allowNotTaken: vi.fn(),
  } as const;
  return {
    desk,
    registry,
    lapses,
    keys,
    answers,
    cards: () => desk.flightCards(),
    ask: (payload: HookPayload, counts = true) => {
      const { id, answer } = desk.ask(null, F, payload);
      void answer.then((a) => answers.push(a));
      if (counts) endsAt = Date.now() + 2 * MIN;
      const watch = watchCountdown(
        { registry: registry as never, permissions: desk },
        'f1',
        payload,
        id as string,
        wait,
      );
      return { id: id as string, watch };
    },
    shows: (counts: boolean) => {
      endsAt = counts ? Date.now() + 2 * MIN : null;
    },
    type: () => {
      typedAt = Date.now();
      endsAt = null;
    },
    leave: () => {
      gone = true;
    },
    close: () => {
      open = false;
    },
  };
}

const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('a prompt with a countdown, kept waiting (#718)', () => {
  it('stops it with one key and waits until the user answers', async () => {
    const t = setup(undefined);
    // The one after three blocked calls: nothing in the call itself tells that it counts down.
    const { id, watch } = t.ask(asks('npm test'));
    await later(3_000);
    expect(t.keys).toEqual(['f1']);
    expect(watch.held()).toBe(true);
    expect(t.cards()[0]?.waitsUntil).toBeUndefined();
    await later(300 * MIN);
    expect(t.keys).toHaveLength(1);
    expect(t.cards()).toHaveLength(1);
    expect(t.answers).toEqual([]);
    // Its batch over with no answer now is no countdown that ran out.
    t.desk.batchEnded('f1', '', () => false);
    expect(t.lapses).toEqual([]);
    expect(t.desk.waits(id)).toBe(false);
  });

  it('presses no key for a prompt that does not count down', async () => {
    const t = setup(undefined);
    const { watch } = t.ask(asks('npm test'), false);
    await later(10 * MIN);
    expect(t.keys).toEqual([]);
    expect(watch.held()).toBe(false);
    expect(t.cards()).toHaveLength(1);
  });

  it('refuses the call when the time the user chose is over, and tells of it', async () => {
    const t = setup('10');
    t.ask(asks('rm -rf logs/*/*'));
    await later(3_000);
    const until = t.cards()[0]?.waitsUntil as number;
    expect(until - Date.now()).toBeGreaterThan(9 * MIN);
    await later(until - Date.now() - 1_000);
    expect(t.cards()).toHaveLength(1);
    await later(2_000);
    expect(t.cards()).toEqual([]);
    expect(t.answers).toEqual([
      {
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: {
            behavior: 'deny',
            message: expect.stringContaining('within 10 minutes, so it was blocked by a time'),
          },
        },
      },
    ]);
    expect(t.lapses).toMatchObject([{ summary: 'rm -rf logs/*/*', allowed: false }]);
  });

  it('takes the limit off once a key is pressed in the tile', async () => {
    const t = setup('30');
    t.ask(asks('rm -rf logs/*/*'));
    await later(5 * MIN);
    expect(t.cards()[0]?.waitsUntil).toBeDefined();
    t.type();
    await later(1_000);
    expect(t.cards()[0]?.waitsUntil).toBeUndefined();
    await later(60 * MIN);
    expect(t.cards()).toHaveLength(1);
    expect(t.lapses).toEqual([]);
  });

  it('gives a prompt behind another its whole time, from when it is shown', async () => {
    const t = setup('10');
    const first = t.ask(asks('npm test'), false);
    t.ask(asks('rm -rf logs/*/*'), false);
    await later(20 * MIN);
    expect(t.keys).toEqual([]);
    expect(t.cards()).toHaveLength(2);
    t.desk.answer(first.id, { decision: 'deny' });
    t.shows(true);
    await later(3_000);
    expect(t.keys).toHaveLength(1);
    expect((t.cards()[0]?.waitsUntil as number) - Date.now()).toBeGreaterThan(9 * MIN);
  });

  it('presses once where the tile is too short to show it, and limits only a removal', async () => {
    const t = setup('10', { cut: true });
    t.ask(asks('npm test'), false);
    await later(3 * MIN);
    expect(t.keys).toHaveLength(1);
    expect(t.cards()[0]?.waitsUntil).toBeUndefined();
    const u = setup('10', { cut: true });
    u.ask(asks('rm -rf logs/*/*'), false);
    await later(3_000);
    expect(u.keys).toHaveLength(1);
  });

  it('presses it unseen for a removal when the screen shows no countdown it can read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup(undefined);
    const { id, watch } = t.ask(asks('rm -rf logs/*/*'), false);
    await later(4_000);
    expect(t.keys).toEqual([]);
    await later(2_000);
    expect(t.keys).toEqual(['f1']);
    expect(watch.held()).toBe(true);
    expect(warn.mock.calls[0]?.[0]).toMatch(/shows no countdown on a prompt that has one/);
    // A countdown it can read after all is still stopped, and nothing ends the card.
    await later(300 * MIN);
    expect(t.keys).toHaveLength(1);
    expect(t.desk.waits(id)).toBe(true);
    // Not once the user has pressed a key there: that stopped it.
    const u = setup(undefined);
    u.ask(asks('rm -rf logs/*/*'), false);
    u.type();
    await later(3 * MIN);
    expect(u.keys).toEqual([]);
    warn.mockRestore();
  });

  it('says how long is really left when the key is not taken, and that it ran out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup(undefined, { takesKey: false });
    const { watch } = t.ask(asks('npm test'));
    const end = Date.now() + 2 * MIN;
    await later(20_000);
    expect(t.keys).toHaveLength(4);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(watch.held()).toBe(false);
    expect(Math.abs((t.cards()[0]?.waitsUntil as number) - end)).toBeLessThan(2_000);
    t.leave();
    await later(2 * MIN);
    expect(t.cards()).toEqual([]);
    expect(t.lapses).toHaveLength(1);
    warn.mockRestore();
  });

  it('stops watching once the card is answered', async () => {
    const t = setup('10');
    const { id, watch } = t.ask(asks('rm -rf logs/*/*'));
    await later(3_000);
    t.desk.answer(id, { decision: 'allow' });
    watch.stop();
    await later(20 * MIN);
    expect(t.lapses).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Claude Code's own two minutes (#705)", () => {
  it('leaves the countdown alone, says until when, and ends the card once the prompt went', async () => {
    const t = setup('claude');
    t.ask(asks('npm test'));
    const end = Date.now() + 2 * MIN;
    await later(1_000);
    expect(Math.abs((t.cards()[0]?.waitsUntil as number) - end)).toBeLessThan(2_000);
    // Time is up, but the screen still shows something else for a moment.
    await later(2 * MIN);
    expect(t.cards()).toHaveLength(1);
    t.leave();
    await later(1_500);
    expect(t.keys).toEqual([]);
    expect(t.cards()).toEqual([]);
    expect(t.lapses).toHaveLength(1);
    expect(t.registry.permissionAnswered).toHaveBeenCalledTimes(1);
  });

  it('says it for a removal at once, only where one can count down', () => {
    const t = setup('claude');
    const until = (payload: HookPayload) => {
      const { id } = t.ask(payload, false);
      const at = t.cards()[0]?.waitsUntil;
      t.desk.drop(id);
      return at;
    };
    expect(until(asks('rm -rf "$DIR"/*'))).toBe(Date.now() + 2 * MIN);
    expect(until(asks('rm -rf a', { permission_mode: 'bypassPermissions' }))).toBeDefined();
    expect(until(asks('rm -rf "$DIR"/*', { permission_mode: 'default' }))).toBeUndefined();
    expect(until(asks('rm -rf "$DIR"/*', { agent_id: 'a1' }))).toBeUndefined();
    expect(until(asks('npm test'))).toBeUndefined();
  });

  it('keeps the card, with no time, once a key was pressed in the tile', async () => {
    const t = setup('claude');
    t.ask(asks('rm -rf "$DIR"/*'));
    await later(30_000);
    t.type();
    await later(1_000);
    expect(t.cards()[0]?.waitsUntil).toBeUndefined();
    await later(10 * MIN);
    expect(t.cards()).toHaveLength(1);
    expect(t.lapses).toEqual([]);
  });
});

describe('an Allow Claude Code did not take, with its countdown stopped (#718)', () => {
  const allowed = () => {
    const t = setup(undefined);
    const { id } = t.ask(asks('rm -rf logs/*/*'));
    t.desk.answer(id, { decision: 'allow' });
    watchAllow(t.registry as never, t.desk, 'f1', id);
    return t;
  };

  it('asks for the user again when the prompt is still open some seconds later', async () => {
    const t = allowed();
    await later(3_000);
    expect(t.registry.allowNotTaken).not.toHaveBeenCalled();
    await later(30_000);
    expect(t.registry.allowNotTaken).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the prompt closed, the call ran, or another card waits', async () => {
    const closed = allowed();
    closed.close();
    const ran = allowed();
    ran.desk.ran('f1', '', 'Bash');
    const other = allowed();
    other.desk.ask(null, F, asks('npm test'));
    await later(60_000);
    for (const t of [closed, ran, other]) {
      expect(t.registry.allowNotTaken).not.toHaveBeenCalled();
    }
  });
});
