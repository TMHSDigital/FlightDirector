import { createHash } from 'node:crypto';
import type { ActsLogLine, AppAct, AppProgram } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTS_OFFERED, type ActOutcome, type ActsLink, AppActs, no } from './app-acts.js';
import { b64, hmac, unb64 } from './app-pairing.js';

const HOUR = 60 * 60_000;
const program: AppProgram = { pid: 7, startedAt: 1, file: 'C:\\Apps\\Helper.exe' };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setUp({ offered = true } = {}) {
  const typed = { digits: '', madeUp: false, confirmed: true };
  const world = {
    typed: typed as typeof typed | null,
    pressed: true as boolean | null,
    program: program as AppProgram | null,
    debugged: false,
    watching: true,
    outcome: { ok: true } as ActOutcome,
    /** What was asked of Electron main, in order. */
    asked: [] as string[],
    /** Set to hold the look at the program. */
    looking: null as Promise<void> | null,
    /** Set to hold the next act. */
    wait: null as Promise<void> | null,
  };
  const ran: AppAct[] = [];
  const stills: (() => boolean)[] = [];
  const dropped: AppAct[] = [];
  const log: ActsLogLine[] = [];
  const told: string[] = [];
  const presses: boolean[] = [];
  let count = 0;
  const acts = new AppActs({
    ...{ offered, now: () => Date.now(), ours: () => 1, changed: () => {} },
    random: () => createHash('sha256').update(String(count++)).digest(),
    host: {
      watch: async () => world.watching,
      count: async () => true,
      typed: async () => world.typed,
      presses: async (on) => {
        presses.push(on);
        return world.watching;
      },
      press: async () => {
        world.asked.push('press');
        return world.pressed;
      },
      program: async () => {
        world.asked.push('program');
        await world.looking;
        return world.program;
      },
    },
    debugged: async () => world.debugged,
    run: (act, still) => {
      ran.push(act);
      stills.push(still);
      const { outcome, wait } = world;
      return {
        text: `did ${act.do}`,
        flight: 'f1',
        drop: () => dropped.push(act),
        done: (wait ?? Promise.resolve()).then(() => outcome),
      };
    },
    log: (line) => log.push(line),
    tell: (text) => told.push(text),
  });
  // biome-ignore lint/suspicious/noExplicitAny: read as an app reads it.
  type Said = any;
  const connect = (app = 'a', seed = 'one') => {
    const said: Said[] = [];
    const link: ActsLink = {
      ...{ app, name: 'Helper', port: 5000 },
      exported: (label) => createHash('sha256').update(seed).update(label).digest(),
      send: (m) => said.push(m),
    };
    return { link, said, last: () => said.at(-1) };
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const na = Buffer.alloc(32, 9);
  const commit = b64(createHash('sha256').update('fd-app-acts-commit-1').update(na).digest());
  /** The app asks, and works out its digits as an app does. */
  const ask = async (c = connect()) => {
    acts.message(c.link, { type: 'acts.ask', commit });
    await settle();
    if (c.last()?.type !== 'acts.nonce') return { ...c, digits: '' };
    const nonce = unb64(c.last().nonce);
    acts.message(c.link, { type: 'acts.open', nonce: b64(na) });
    await settle();
    const exported = c.link.exported('fd-app-acts-1');
    const hash = createHash('sha256').update('fd-app-acts-digits-1').update(exported);
    const digits = String(hash.update(na).update(nonce).digest().readUInt32BE(0) % 1_000_000);
    return { ...c, digits: digits.padStart(6, '0') };
  };
  const type = (digits: string) => {
    world.typed = { digits, madeUp: false, confirmed: true };
    return acts.allow(digits);
  };
  const open = async (c = connect()) => {
    const asked = await ask(c);
    expect(await type(asked.digits)).toBeNull();
    expect(asked.last()).toMatchObject({ type: 'acts', state: 'open', left: 8 * HOUR });
    const key = Buffer.from(unb64(asked.last().grant));
    const bind = asked.link.exported('fd-app-acts-bind-1');
    let n = 0;
    const send = async (act: Record<string, unknown>, k = key) => {
      const body = JSON.stringify({ id: `i${++n}`, ...act });
      acts.message(asked.link, { type: 'act', body, mac: b64(hmac(k, 'act', bind, body)) });
      await settle();
      const m = asked.last();
      if (m?.type !== 'act.result') return m;
      expect(m.mac).toBe(b64(hmac(key, 'result', bind, m.body)));
      return JSON.parse(m.body);
    };
    return { ...asked, key, bind, send };
  };
  return {
    stills,
    dropped,
    acts,
    world,
    ran,
    log,
    told,
    presses,
    connect,
    ask,
    type,
    open,
    settle,
    commit,
    na,
  };
}
const stop = { do: 'stop', flight: 'f1', startedAt: 1 };

it('offers no acts until the user decides so', async () => {
  expect(ACTS_OFFERED).toBe(false);
  const { ask, acts } = setUp({ offered: false });
  const c = await ask();
  expect(c.said).toEqual([{ type: 'acts', state: 'closed', why: 'refused' }]);
  expect(acts.state().ask).toBeNull();
});

describe('the Allow', () => {
  it('opens with the digits the app shows, for the program that asked', async () => {
    const { acts, open, ran, log } = setUp();
    const c = await open();
    expect(acts.state()).toMatchObject({ ask: null, open: { name: 'Helper', done: 0 } });
    expect(await c.send(stop)).toEqual({ id: 'i1', ok: true });
    expect(ran).toEqual([{ id: 'i1', ...stop }]);
    expect(acts.state()).toMatchObject({
      open: { done: 1 },
      last: { text: 'Through Helper: did stop', flight: 'f1' },
    });
    expect(log.map((l) => l.text)).toEqual(['You allowed it to act', 'did stop']);
  });

  it('says which program asks, and when it is another than last time', async () => {
    const { acts, ask, open, world } = setUp();
    await open();
    acts.end('ended');
    await vi.advanceTimersByTimeAsync(61_000);
    world.program = { ...program, file: 'C:\\Temp\\Helper.exe' };
    await ask();
    expect(acts.state().ask).toMatchObject({ file: 'C:\\Temp\\Helper.exe', otherFile: true });
  });

  it('takes no digits a program typed, and none without a press of its own', async () => {
    const { acts, ask, world, type } = setUp();
    const { digits } = await ask();
    world.typed = { digits, madeUp: true, confirmed: true };
    expect(await acts.allow(digits)).toMatch(/Another program typed/);
    world.typed = { digits: '', madeUp: false, confirmed: true };
    expect(await acts.allow(digits)).toMatch(/Type all six digits again/);
    world.typed = { digits, madeUp: false, confirmed: false };
    world.pressed = false;
    expect(await acts.allow(digits)).toMatch(/Press Allow/);
    expect(acts.state().open).toBeNull();
    world.pressed = true;
    expect(await acts.allow(digits)).toBeNull();
    expect(await type(digits)).toMatch(/No app is asking/);
  });

  it('is not given when what checks it cannot run, or another program holds the connection', async () => {
    for (const broken of [{ watching: false }, { program: null }, { debugged: true }]) {
      const { acts, ask, world } = setUp();
      Object.assign(world, broken);
      const c = await ask();
      expect(c.last()).toMatchObject({ type: 'acts', state: 'closed' });
      expect(acts.state().ask).toBeNull();
    }
    const { acts, ask, world, type } = setUp();
    const { digits } = await ask();
    world.program = { ...program, startedAt: 2 };
    expect(await type(digits)).toMatch(/could not check/);
    expect(acts.state()).toMatchObject({ ask: null, open: null });
  });

  it('closes after three wrong tries, and asks nothing more until the user says so', async () => {
    const { acts, ask, connect, type, commit, world, presses, log } = setUp();
    for (let i = 0; i < 3; i++) {
      const c = await ask();
      expect(c.digits).not.toBe('');
      const wrong = c.digits === '000000' ? '000001' : '000000';
      expect(await type(wrong)).toMatch(/not the digits/);
      expect(await type(wrong)).toMatch(/not the digits/);
      expect(await type(wrong)).toMatch(/three times/);
      expect(await type(c.digits)).toMatch(/No app is asking/);
      await vi.advanceTimersByTimeAsync(61_000);
    }
    expect(acts.state().note?.text).toMatch(/three times/);
    expect((await ask()).last()).toMatchObject({ state: 'closed', why: 'refused' });
    // Not for a click a program made up; with a real one it may ask again.
    world.pressed = false;
    world.typed = null;
    expect(presses.at(-1)).toBe(true);
    expect(await acts.askAgain()).toMatch(/with your mouse/);
    expect(acts.state().note).not.toBeNull();
    world.pressed = true;
    expect(await acts.askAgain()).toBeNull();
    expect(presses.at(-1)).toBe(false);
    expect(log.filter((l) => l.text === 'It asked to act, and was not allowed')).toHaveLength(3);
    const again = connect();
    acts.message(again.link, { type: 'acts.ask', commit });
    await vi.advanceTimersByTimeAsync(0);
    expect(again.last().type).toBe('acts.nonce');
  });

  it('is asked for at most once a minute, by one app at a time, and only for two minutes', async () => {
    const { acts, ask, connect } = setUp();
    const c = await ask();
    expect((await ask(connect('b'))).last()).toMatchObject({ why: 'refused' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.last()).toMatchObject({ state: 'closed', why: 'refused' });
    acts.refuse();
    await ask();
    acts.refuse();
    const soon = await ask();
    expect(soon.last()).toMatchObject({ state: 'closed', why: 'refused' });
  });

  it('is over when the nonce does not fit what was committed to', async () => {
    const { acts, connect, commit, settle } = setUp();
    const c = connect();
    acts.message(c.link, { type: 'acts.ask', commit });
    await settle();
    acts.message(c.link, { type: 'acts.open', nonce: b64(Buffer.alloc(32, 1)) });
    await settle();
    expect(c.last()).toMatchObject({ state: 'closed', why: 'wrong' });
    expect(acts.state().ask).toBeNull();
  });
});

describe('what ends it', () => {
  it('ends at eight hours, by the clock and at the act itself', async () => {
    const { acts, open } = setUp();
    const c = await open();
    await vi.advanceTimersByTimeAsync(8 * HOUR - 1000);
    expect(acts.state().open?.left).toBe(1000);
    // The PC slept: time has gone by, and no timer ran.
    vi.setSystemTime(Date.now() + 2000);
    expect(await c.send(stop)).toMatchObject({ state: 'closed', why: 'time' });
    expect(acts.state()).toMatchObject({ open: null, note: null });
  });

  it('ends on End now, on goodbye, and when the app stays away for ten minutes', async () => {
    for (const how of ['app', 'user', 'bye', 'away'] as const) {
      const { acts, open, presses } = setUp();
      const c = await open();
      if (how === 'app') acts.message(c.link, { type: 'acts.end' });
      if (how === 'user') acts.end('ended');
      if (how === 'bye') acts.leave('a');
      if (how === 'away') {
        acts.disconnected(c.link);
        await vi.advanceTimersByTimeAsync(9 * 60_000);
        expect(acts.state().open).not.toBeNull();
        await vi.advanceTimersByTimeAsync(61_000);
      }
      expect(acts.state()).toMatchObject({ open: null, note: null });
      expect(presses.at(-1)).toBe(false);
    }
  });

  it.each([
    ['second', (s: ReturnType<typeof setUp>) => s.acts.second('a')],
    ['wrong', (s: ReturnType<typeof setUp>) => s.acts.malformed('a')],
  ] as const)('ends on %s, says so, and asks nothing until the user lets it', async (why, does) => {
    const s = setUp();
    const c = await s.open();
    does(s);
    expect(c.last()).toEqual({ type: 'acts', state: 'closed', why });
    expect(s.acts.state().note?.text).toContain('Helper may not act');
    expect(s.told).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await s.ask()).last()).toMatchObject({ why: 'refused' });
  });

  it('ends on a wrong MAC, an act that fits no schema, and an id used for something else', async () => {
    const bad: [Record<string, unknown>, Buffer<ArrayBuffer>?][] = [
      [stop, Buffer.alloc(32)],
      [{ do: 'allow', wait: 'w1' }],
      [{ ...stop, id: 'same', startedAt: 2 }],
      [{ do: 'prompt', flight: 'f1', rev: 1, text: 'x'.repeat(8001) }],
      [{ do: 'start', folder: 'p', name: null, text: null, mode: 'auto' }],
    ];
    for (const [act, key] of bad) {
      const { open, ran } = setUp();
      const c = await open();
      await c.send({ ...stop, id: 'same' });
      expect(await c.send(act, key)).toMatchObject({ state: 'closed', why: 'wrong' });
      expect(ran).toHaveLength(1);
    }
  });

  it('ends when another program sends the act, or a debugger is there', async () => {
    for (const [change, why] of [
      [{ program: { ...program, pid: 8 } }, 'program'],
      [{ debugged: true }, 'debugger'],
      [{ pressed: null }, 'press'],
    ] as const) {
      const { open, world, ran } = setUp();
      const c = await open();
      Object.assign(world, change);
      expect(await c.send(stop)).toMatchObject({ state: 'closed', why });
      expect(ran).toEqual([]);
    }
  });
});

it('may be asked for three times in all, the no of the user counted', async () => {
  const { acts, ask } = setUp();
  for (let i = 0; i < 3; i++) {
    await ask();
    acts.refuse();
    await vi.advanceTimersByTimeAsync(61_000);
  }
  expect(acts.state().note?.text).toMatch(/three times/);
  // The user removed it, which is an answer as well.
  acts.forget('a');
  expect(acts.state().note).toBeNull();
});

it('keeps the note of each app', async () => {
  const { acts, ask, connect } = setUp();
  await ask(connect('a'));
  acts.malformed('a');
  await ask(connect('b'));
  acts.second('b');
  expect(acts.state().note?.text).toMatch(/did not fit/);
  await acts.askAgain();
  expect(acts.state().note?.text).toMatch(/another program/);
  await acts.askAgain();
  expect(acts.state().note).toBeNull();
});

it('writes out what does not show', async () => {
  const { acts, ask, world } = setUp();
  world.program = { ...program, file: 'C:\\a\u202eexe.b' };
  await ask();
  expect(acts.state().ask?.file).toBe('C:\\a[U+202E]exe.b');
});

describe('an act', () => {
  it('that cannot be checked, or whose app went away, is not done and no alarm', async () => {
    const { acts, open, world, ran, settle, log } = setUp();
    const c = await open();
    world.program = null;
    expect(await c.send(stop)).toMatchObject({ code: 'refused' });
    world.program = program;
    const going = c.send(stop);
    acts.disconnected(c.link);
    await going;
    await settle();
    expect(ran).toEqual([]);
    expect(acts.state()).toMatchObject({ note: null, open: { done: 0 } });
    expect(log).toHaveLength(1);
  });

  it('under way hears that the Allow has ended', async () => {
    const { acts, open, world, stills, dropped } = setUp();
    const c = await open();
    world.wait = new Promise(() => {});
    await c.send(stop);
    expect([stills[0]?.(), dropped.length]).toEqual([true, 0]);
    acts.end('ended');
    expect([stills[0]?.(), dropped.length]).toEqual([false, 1]);
  });

  it('is not done without a press, and five of those end the Allow', async () => {
    const { open, world, ran, acts } = setUp();
    const c = await open();
    world.pressed = false;
    for (let i = 0; i < 4; i++) {
      expect(await c.send(stop)).toMatchObject({ ok: false, code: 'no-press' });
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(await c.send(stop)).toMatchObject({ state: 'closed', why: 'press' });
    expect(ran).toEqual([]);
    expect(acts.state().note).not.toBeNull();
  });

  it('takes its press when it arrives, however long the checks after it are', async () => {
    const { open, world, ran, settle } = setUp();
    const c = await open();
    let looked = () => {};
    world.looking = new Promise((resolve) => {
      looked = resolve;
    });
    world.asked = [];
    const sent = c.send(stop);
    await settle();
    expect(world.asked).toEqual(['press', 'program']);
    // The press is too old by now for one that asks only now.
    world.pressed = false;
    looked();
    await sent;
    await settle();
    expect(ran).toHaveLength(1);
    expect(JSON.parse(c.last().body)).toMatchObject({ ok: true });
  });

  it('is not done when the checks took so long that its press is old', async () => {
    const { open, world, ran, settle, acts } = setUp();
    const c = await open();
    world.looking = new Promise((resolve) => setTimeout(resolve, 5001));
    await c.send(stop);
    await vi.advanceTimersByTimeAsync(5001);
    await settle();
    expect(ran).toEqual([]);
    expect(JSON.parse(c.last().body)).toMatchObject({ code: 'refused' });
    expect(acts.state().open).not.toBeNull();
  });

  it('is refused while another is under way, and leaves the press alone', async () => {
    const { open, world, ran, settle, acts } = setUp();
    const c = await open();
    let done = () => {};
    world.wait = new Promise((resolve) => {
      done = resolve;
    });
    await c.send(stop);
    world.asked = [];
    expect(await c.send(stop)).toMatchObject({
      code: 'busy',
      why: expect.stringMatching(/another/),
    });
    expect(world.asked).toEqual([]);
    done();
    await settle();
    // Nothing waited in line for it, and the next one is done as before.
    expect(ran).toHaveLength(1);
    expect(await c.send(stop)).toMatchObject({ ok: true });
    expect(acts.state().note).toBeNull();
  });

  it('is refused over each limit, which also ends the Allow', async () => {
    const start = { do: 'start', folder: 'p', name: null, text: null };
    for (const [act, gap, fine] of [
      [stop, 1000, 6],
      [stop, 15_000, 20],
      [start, 15_000, 5],
      [stop, 61_000, 150],
    ] as const) {
      const { open, ran, acts } = setUp();
      const c = await open();
      for (let i = 0; i < fine; i++) {
        expect(await c.send(act)).toMatchObject({ ok: true });
        await vi.advanceTimersByTimeAsync(gap);
      }
      expect(await c.send(act)).toMatchObject({ state: 'closed', why: 'limit' });
      expect(c.said.at(-2).body).toContain('too-many');
      expect(ran).toHaveLength(fine);
      expect(acts.state().open).toBeNull();
    }
  });

  it('is done once, however often it is sent', async () => {
    const { open, ran, acts, settle } = setUp();
    const c = await open();
    await c.send({ ...stop, id: 'x' });
    expect(await c.send({ ...stop, id: 'x' })).toMatchObject({ id: 'x', code: 'repeated' });
    expect(ran).toHaveLength(1);
    acts.message(c.link, { type: 'act.look', id: 'x' });
    await settle();
    expect(JSON.parse(c.last().body)).toEqual({ id: 'x', ok: true });
    acts.message(c.link, { type: 'act.look', id: 'y' });
    expect(JSON.parse(c.last().body)).toMatchObject({ code: 'unknown' });
  });

  it('answers within fifteen seconds, and later once it is known', async () => {
    const { open, world, acts } = setUp();
    const c = await open();
    let done = () => {};
    world.wait = new Promise((resolve) => {
      done = resolve;
    });
    world.outcome = no('not-taken', 'Claude did not start on it');
    await c.send(stop);
    await vi.advanceTimersByTimeAsync(14_500);
    expect(JSON.parse(c.last().body)).toMatchObject({ code: 'pending' });
    done();
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(c.last().body)).toMatchObject({ code: 'not-taken' });
    expect(acts.state().open?.done).toBe(0);
  });
});

describe('a connection that broke off', () => {
  it('goes on with the same Allow only for who has its key, on the new connection', async () => {
    const { acts, open, connect, settle, ran } = setUp();
    const c = await open();
    acts.disconnected(c.link);
    expect(await c.send(stop)).toMatchObject({ why: 'wrong' });
    expect(ran).toEqual([]);

    const s = setUp();
    const first = await s.open();
    s.acts.disconnected(first.link);
    const next = connect('a', 'two');
    const bind = next.link.exported('fd-app-acts-bind-1');
    s.acts.message(next.link, { type: 'acts.resume', mac: b64(hmac(first.key, 'resume', bind)) });
    await settle();
    expect(next.said).toEqual([
      { type: 'acts', state: 'open', mac: b64(hmac(first.key, 'resumed', bind)) },
    ]);
  });

  it('ends it for a wrong MAC, one of the old connection, or another program', async () => {
    for (const how of ['zero', 'old', 'program'] as const) {
      const { acts, open, connect, settle, world } = setUp();
      const c = await open();
      acts.disconnected(c.link);
      const next = connect('a', 'two');
      const bind = how === 'old' ? c.bind : next.link.exported('fd-app-acts-bind-1');
      if (how === 'program') world.program = { ...program, pid: 9 };
      const mac = how === 'zero' ? Buffer.alloc(32) : hmac(c.key, 'resume', bind);
      acts.message(next.link, { type: 'acts.resume', mac: b64(mac) });
      await settle();
      expect(next.last()).toMatchObject({ why: how === 'program' ? 'program' : 'wrong' });
      expect(acts.state().open).toBeNull();
      expect(acts.state().note).not.toBeNull();
    }
  });
});
