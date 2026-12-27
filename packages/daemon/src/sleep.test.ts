import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, FlightRecord, ServerMessage, SleepRecord } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { FlightRegistry, STILL_WAKING, type Subscriber } from './flights.js';
import {
  awakeReason,
  NO_CHANGES,
  type SleepFacts,
  SleepWatch,
  sleepAfterMs,
  sleepsNow,
  wakeArgs,
  wakeFailure,
} from './sleep.js';
import type { TranscriptTokens } from './transcript-tokens.js';

const HOUR = 3_600_000;
const NOW = 10 * HOUR;

const facts = (info: Partial<FlightInfo> = {}, more: Partial<SleepFacts> = {}): SleepFacts => ({
  info: {
    id: 'a',
    status: 'idle',
    exit: null,
    sessionId: 'deadbeef-0000-4000-8000-000000000001',
    hasConversation: true,
    ...info,
  } as FlightInfo,
  shown: false,
  boxEmpty: true,
  typing: false,
  waiting: false,
  usedAt: NOW - HOUR,
  ...more,
});
const quiet = { mission: undefined, running: 0, knowsRunning: true };

describe('what may sleep (#641)', () => {
  it('puts an idle or done flight to sleep after the time in settings', () => {
    expect(sleepsNow(facts(), quiet, {}, NOW)).toBe(true);
    expect(sleepsNow(facts({ status: 'done' }), quiet, {}, NOW)).toBe(true);
    expect(sleepsNow(facts(), quiet, {}, NOW - 1)).toBe(false);
    expect(sleepsNow(facts(), quiet, { sleepAfter: '120' }, NOW)).toBe(false);
    expect(sleepsNow(facts(), quiet, { sleepAfter: 'off' }, NOW * 10)).toBe(false);
    expect([sleepAfterMs(), sleepAfterMs('30'), sleepAfterMs('off')]).toEqual([
      HOUR,
      HOUR / 2,
      null,
    ]);
  });

  it.each<[string, Partial<FlightInfo>, Partial<SleepFacts>]>([
    ['working', { status: 'working' }, {}],
    ['starting', { status: 'starting' }, {}],
    ['in the background', { status: 'background' }, {}],
    ['with a shell or subagent', { background: [{ type: 'shell' }] as never }, {}],
    ['scheduled', { status: 'scheduled' }, {}],
    ['paused at the usage limit', { status: 'paused' }, {}],
    ['with a continue set', { continueAt: NOW + 1 }, {}],
    ['needing you', { status: 'needs-you' }, {}],
    ['with a call that waits', {}, { waiting: true }],
    ['with a queued prompt', { queued: true }, {}],
    ['with a first prompt to type', { promptPending: true }, {}],
    ['with a prompt just typed', {}, { typing: true }],
    ['with something in its prompt box', {}, { boxEmpty: false }],
    ['with a menu open', { local: 'menu' }, {}],
    ['choosing a conversation', { choosing: true }, {}],
    ['still setting up', { settingUp: true }, {}],
    ['without hooks', { hooksMissing: true }, {}],
    ['without a conversation', { hasConversation: false }, {}],
    ['without a session', { sessionId: null }, {}],
    ['that ended', { exit: { exitCode: 0 } as never }, {}],
    ['the Assistant', { role: 'assistant' }, {}],
    ['the sign-in', { signIn: true }, {}],
    ['asleep already', { status: 'asleep' }, {}],
  ])('never one %s, also when asked by hand', (_what, info, more) => {
    expect(awakeReason(facts(info, more), quiet)).toEqual(expect.any(String));
    expect(sleepsNow(facts(info, more), quiet, {}, NOW)).toBe(false);
  });

  it('never one with a program of its commands running, or in a running mission', () => {
    expect(awakeReason(facts(), { mission: undefined, running: 1 })).toMatch(/still runs/);
    expect(sleepsNow(facts(), { ...quiet, running: 1 }, {}, NOW)).toBe(false);
    // Not known (yet): by hand it may, by itself it does not, except where nothing is watched.
    expect(awakeReason(facts(), { mission: undefined, running: null })).toBeNull();
    expect(sleepsNow(facts(), { ...quiet, running: null }, {}, NOW)).toBe(false);
    expect(sleepsNow(facts(), { ...quiet, running: null, knowsRunning: false }, {}, NOW)).toBe(
      true,
    );
    const mission = (at: object) => ({ ...quiet, mission: at as never });
    expect(sleepsNow(facts(), mission({ landedAt: null }), {}, NOW)).toBe(false);
    expect(sleepsNow(facts(), mission({ landedAt: 1 }), {}, NOW)).toBe(true);
  });

  it('leaves alone, by itself, one on screen, one that asked, and one with Remote Control', () => {
    for (const f of [
      facts({}, { shown: true }),
      facts({ asked: true }),
      facts({ remote: 'api' }),
    ]) {
      expect(sleepsNow(f, quiet, {}, NOW)).toBe(false);
      expect(awakeReason(f, quiet)).toBeNull();
    }
    expect(sleepsNow(facts({ remote: 'api' }), quiet, { sleepRemote: true }, NOW)).toBe(true);
  });

  it('counts from the reset for one the usage limit stopped', () => {
    const limited = (resetAt?: number) => facts({ limit: { resetAt } as never });
    expect(sleepsNow(limited(), quiet, {}, NOW)).toBe(false);
    expect(sleepsNow(limited(NOW + 1), quiet, {}, NOW)).toBe(false);
    expect(sleepsNow(limited(NOW - HOUR + 1), quiet, {}, NOW)).toBe(false);
    expect(sleepsNow(limited(NOW - HOUR), quiet, {}, NOW)).toBe(true);
  });

  it('puts the longest unused to sleep first, a few at a time, and none before settings are read', () => {
    const slept: string[] = [];
    const list = [1, 5, 3, 4, 2].map((n) => facts({ id: `f${n}` }, { usedAt: NOW - n * HOUR }));
    let settings: object | undefined;
    const watch = new SleepWatch(
      { sleepFacts: () => list, sleep: (id) => void slept.push(id) },
      { settings: () => settings, around: () => quiet, knowsRunning: true, now: () => NOW },
    );
    watch.look();
    expect(slept).toEqual([]);
    settings = {};
    watch.look();
    expect(slept).toEqual(['f5', 'f4', 'f3']);
  });

  it('wakes with its own flags, and the permission mode its session was in last', () => {
    const args = ['--model', 'opus', '--permission-mode', 'plan', '--chrome'];
    expect(wakeArgs(args, 'plan')).toEqual(args);
    expect(wakeArgs(args, undefined)).toEqual(args);
    const plain = ['--model', 'opus', '--chrome'];
    expect(wakeArgs(args, 'acceptEdits')).toEqual([...plain, '--permission-mode', 'acceptEdits']);
    expect(wakeArgs(plain, 'default')).toEqual([...plain, '--permission-mode', 'manual']);
    expect(wakeArgs(args, 'bypassPermissions')).toEqual(plain);
    // Another model chosen in the session: Claude Code goes back to that one itself.
    const changes = { model: 'claude-sonnet-5-6', dirs: ['C:\\in', 'C:\\new dir'], dropped: [] };
    expect(wakeArgs(['--model', 'opus', '--add-dir', 'C:\\in'], 'plan', changes)).toEqual([
      ...['--model', 'claude-sonnet-5-6', '--add-dir', 'C:\\in', '--add-dir', 'C:\\new dir'],
      ...['--permission-mode', 'plan'],
    ]);
    expect(wakeArgs(['--model', 'opus'], undefined, { ...NO_CHANGES, model: '' })).toEqual([]);
    const dropped = { model: null, dirs: [], dropped: ['c:\\IN'] };
    expect(wakeArgs(['--add-dir', 'C:\\in', '--chrome'], undefined, dropped)).toEqual(['--chrome']);
  });

  it('says why a wake failed', () => {
    expect(wakeFailure(['No conversation found with session ID: x', ''], 1)).toMatch(/no longer/);
    expect(wakeFailure(['', 'Bad thing  happened', '>'], 3)).toBe(
      'Claude Code ended as it started (code 3): Bad thing happened',
    );
    expect(wakeFailure([], 1)).toBe('Claude Code ended as it started (code 1)');
  });
});

const CWD = path.join(os.tmpdir(), 'Jane Doe', 'My Repo');
const SESSION = 'deadbeef-0000-4000-8000-000000000001';
const LINE = '─'.repeat(100);
/** Claude Code's prompt box with this in it. */
const box = (text = '') => `\x1b[2J\x1b[H${LINE}\r\n❯ ${text}\r\n${LINE}\x1b[2;${3 + text.length}H`;

class FakePty {
  static pids = 100;
  pid = ++FakePty.pids;
  writes: string[] = [];
  killed = false;
  #data: ((d: string) => void)[] = [];
  #exit: ((e: { exitCode: number }) => void)[] = [];
  onData = (fn: (d: string) => void) => {
    this.#data.push(fn);
    return { dispose: () => {} };
  };
  onExit = (fn: (e: { exitCode: number }) => void) => {
    this.#exit.push(fn);
    return { dispose: () => {} };
  };
  write(d: string) {
    this.writes.push(d);
    // Claude Code draws what is pasted into its box, and empties it on Enter.
    if (d === '\r') this.emitData(box());
    else if (/[a-z]/i.test(d))
      this.emitData(box(d.split('\x1b[200~').join('').split('\x1b[201~').join('')));
  }
  resize() {}
  kill() {
    this.killed = true;
  }
  emitData(d: string) {
    for (const fn of this.#data) fn(d);
  }
  emitExit(exitCode: number) {
    for (const fn of this.#exit) fn({ exitCode });
  }
}

function board(tokens?: TranscriptTokens) {
  const ptys: FakePty[] = [];
  const spawned: { args: string[]; flightId: string; hookToken: string }[] = [];
  const gone = { folder: false };
  const registry = new FlightRegistry(
    (s) => {
      spawned.push(s as never);
      const p = new FakePty();
      ptys.push(p);
      return p as never;
    },
    {
      isDirectory: () => !gone.folder,
      noSessionStart: false,
      soon: (fn) => fn(),
      ...(tokens ? { tokens } : {}),
    },
  );
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const last = () => ptys.at(-1) as FakePty;
  /** A flight at rest after one turn. */
  const idle = async (args: string[] = []) => {
    const { id } = registry.create(CWD, { args });
    const pty = last();
    pty.emitData(box());
    const hook = (hook_event_name: string, more = {}) =>
      registry.hook(id, { hook_event_name, session_id: SESSION, ...more } as never);
    hook('SessionStart');
    hook('UserPromptSubmit', { prompt: 'x' });
    hook('Stop', { last_assistant_message: 'All done.\n\nThe second part.' });
    await tick(5000);
    return { id, pty, hook };
  };
  const asleep = async (args: string[] = []) => {
    const f = await idle(args);
    registry.sleep(f.id);
    f.pty.emitExit(0);
    await tick(100);
    return f;
  };
  /** The program that wakes comes up. */
  const up = async (id: string, pty = last()) => {
    pty.emitData(box());
    registry.hook(id, {
      hook_event_name: 'SessionStart',
      session_id: SESSION,
      source: 'resume',
    } as never);
    await tick(5000);
  };
  const typed = (pty: FakePty, text: string) => pty.writes.filter((w) => w.includes(text)).length;
  return { registry, ptys, spawned, gone, tick, idle, asleep, up, last, typed };
}

const watcher = (): Subscriber & { msgs: ServerMessage[] } => {
  const msgs: ServerMessage[] = [];
  return { msgs, send: (m) => msgs.push(m) };
};

describe('sleeping and waking (#641)', () => {
  const timed = (name: string, run: () => Promise<void>) =>
    it(name, async () => {
      vi.useFakeTimers();
      const quietly = [
        vi.spyOn(console, 'warn').mockImplementation(() => undefined),
        vi.spyOn(console, 'log').mockImplementation(() => undefined),
      ];
      try {
        await run();
      } finally {
        for (const spy of quietly) spy.mockRestore();
        vi.useRealTimers();
      }
    });

  timed('ends its program and keeps the flight, its row, and its last message', async () => {
    const { registry, idle, tick } = board();
    const { id, pty } = await idle();
    expect(awakeReason(registry.sleepFactsOf(id), quiet)).toBeNull();
    registry.sleep(id);
    expect(pty.killed).toBe(true);
    pty.emitExit(1);
    await tick(100);
    expect(registry.info(id)).toMatchObject({
      ...{ status: 'asleep', exit: null, pid: 0, sessionId: SESSION, unseen: true },
      ...{ summary: 'All done.', lastMessage: 'All done.\n\nThe second part.' },
    });
  });

  timed('wakes when it is opened, with its conversation, in the same flight', async () => {
    const { registry, spawned, asleep, up, tick } = board();
    const { id } = await asleep(['--model', 'opus']);
    const sub = watcher();
    registry.attach(id, sub);
    await tick(100);
    expect(spawned).toHaveLength(2);
    expect(spawned[1]).toMatchObject({
      flightId: id,
      args: ['--resume', SESSION, '--model', 'opus'],
    });
    expect(spawned[1]?.hookToken).not.toBe(spawned[0]?.hookToken);
    expect(registry.info(id)).toMatchObject({ status: 'asleep', waking: true });
    await up(id);
    expect(registry.info(id)).toMatchObject({ status: 'idle', exit: null });
    expect(registry.info(id).waking).toBeUndefined();
    expect(registry.info(id).lastMessage).toBeUndefined();
  });

  // Claude Code asks this about a long conversation, on some plans, when it is gone back to.
  const summaryQuestion = [
    '\x1b[2J\x1b[HResuming the full session uses a lot of your usage limits.',
    '❯ 1. Resume from summary (instant, recommended)',
    '  2. Resume full session as-is',
    'enter to confirm · esc to cancel',
  ].join('\r\n');

  timed('holds the prompt while Claude Code asks whether to resume from a summary', async () => {
    const { registry, asleep, up, last, typed, tick } = board();
    const { id } = await asleep();
    registry.promptFlights([id], 'run the tests');
    await tick(100);
    last().emitData(summaryQuestion);
    await tick(60_000);
    expect(registry.info(id)).toMatchObject({ status: 'needs-you', queued: true });
    registry.promptFlights([id], 'run the tests');
    expect(typed(last(), 'run the tests')).toBe(0);
    expect(last().writes).not.toContain('\r');
    registry.input(id, '\r');
    await up(id);
    await tick(5000);
    expect(typed(last(), 'run the tests')).toBe(1);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'run the tests' } as never);
    await tick(30_000);
    expect(registry.info(id)).toMatchObject({ status: 'working', exit: null });
    expect(registry.info(id).queued).toBeFalsy();
    expect(typed(last(), 'run the tests')).toBe(1);
  });

  timed('does not type a prompt again when Claude Code asks that once it is sent', async () => {
    const { registry, asleep, up, last, typed, tick } = board();
    const { id } = await asleep();
    registry.promptFlights([id], 'run the tests');
    await tick(100);
    await up(id);
    expect(typed(last(), 'run the tests')).toBe(1);
    last().emitData(summaryQuestion);
    await tick(60_000);
    expect(registry.info(id).status).toBe('needs-you');
    const enters = last().writes.filter((w) => w === '\r').length;
    registry.input(id, '\r');
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'run the tests' } as never);
    await tick(30_000);
    expect(registry.info(id).status).toBe('working');
    expect(registry.info(id).notTaken).toBeUndefined();
    expect(typed(last(), 'run the tests')).toBe(1);
    // The one more is the user's own answer.
    expect(last().writes.filter((w) => w === '\r')).toHaveLength(enters + 1);
  });

  timed('wakes in the mode its screen showed, though no turn has run in it', async () => {
    const { registry, spawned, idle, tick } = board();
    const { id, pty, hook } = await idle(['--permission-mode', 'auto']);
    hook('UserPromptSubmit', { prompt: 'x', permission_mode: 'auto' });
    hook('Stop', { permission_mode: 'auto' });
    const foot = `\r\n\r\n  ⏸ manual mode on · ? for shortcuts\x1b[2;3H`;
    pty.emitData(`\x1b[2J\x1b[H${LINE}\r\n❯ \r\n${LINE}${foot}`);
    await tick(5000);
    registry.sleep(id);
    pty.emitExit(0);
    expect(registry.sleepRecord(id)?.mode).toBe('manual');
    registry.wake(id);
    await tick(100);
    expect(spawned[1]?.args).toEqual(['--resume', SESSION, '--permission-mode', 'manual']);
  });

  timed('wakes on the model and with the folder the user chose in the session', async () => {
    const asked: [string, number][] = [];
    const tokens = {
      see: async () => null,
      forget: () => {},
      changes: async (file: string, since: number) => {
        asked.push([file, since]);
        return { model: 'claude-sonnet-5-6', dirs: ['C:\\docs'], dropped: [] };
      },
    };
    const { registry, spawned, idle, tick } = board(tokens as never);
    const { id, pty, hook } = await idle(['--model', 'haiku']);
    hook('UserPromptSubmit', { prompt: 'x', transcript_path: 'C:\\t.jsonl' });
    hook('Stop', { transcript_path: 'C:\\t.jsonl' });
    await tick(5000);
    registry.sleep(id);
    pty.emitExit(0);
    registry.wake(id);
    await tick(100);
    expect(asked).toEqual([['C:\\t.jsonl', expect.any(Number)]]);
    expect(spawned[1]?.args).toEqual([
      ...['--resume', SESSION, '--model', 'claude-sonnet-5-6', '--add-dir', 'C:\\docs'],
    ]);
    expect(registry.sleepRecord(id)).toMatchObject({
      model: 'claude-sonnet-5-6',
      addDirs: ['C:\\docs'],
    });
  });

  timed('types a prompt once, after it is up, also when it is sent twice', async () => {
    const { registry, asleep, up, last, typed, tick, ptys } = board();
    const { id } = await asleep();
    expect(registry.promptFlights([id], 'run the tests')).toMatchObject({
      sent: [id],
      woken: [id],
      skipped: [],
    });
    registry.promptFlights([id], 'run the tests');
    await tick(1000);
    expect(ptys).toHaveLength(2);
    expect(typed(last(), 'run the tests')).toBe(0);
    await up(id);
    expect(typed(last(), 'run the tests')).toBe(1);
    expect(last().writes.filter((w) => w === '\r')).toHaveLength(1);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'run the tests' } as never);
    await tick(30_000);
    expect(registry.info(id).status).toBe('working');
    expect(registry.info(id).queued).toBeFalsy();
    expect(typed(last(), 'run the tests')).toBe(1);
  });

  timed('waits for the old program to end before it starts the new one', async () => {
    const { registry, idle, ptys, tick } = board();
    const { id, pty } = await idle();
    registry.sleep(id);
    registry.wake(id);
    await tick(1000);
    expect(ptys).toHaveLength(1);
    pty.emitExit(0);
    await tick(100);
    expect(ptys).toHaveLength(2);
    expect(registry.info(id).exit).toBeNull();
  });

  timed(
    'says why it could not wake, keeps the prompt, and types it once a wake works',
    async () => {
      const { registry, asleep, up, last, typed, tick, ptys } = board();
      const { id } = await asleep();
      registry.promptFlights([id], 'run the tests');
      const settled = registry.promptSettled(id);
      await tick(100);
      last().emitData(`No conversation found with session ID: ${SESSION}\r\n`);
      await tick(50);
      last().emitExit(1);
      await tick(100);
      expect(registry.info(id)).toMatchObject({
        ...{ status: 'asleep', exit: null, queued: true },
        wakeFailed: 'Claude Code no longer has its conversation',
      });
      expect(await settled).toMatch(/could not be woken/);
      expect(registry.heldAsleep(id)).toBe('run the tests');
      // Opening it does not try the same again by itself; Wake does.
      registry.attach(id, watcher());
      await tick(1000);
      expect(ptys).toHaveLength(2);
      registry.wake(id);
      await tick(100);
      expect(registry.info(id).wakeFailed).toBeUndefined();
      await up(id);
      expect(typed(last(), 'run the tests')).toBe(1);
    },
  );

  timed('sleeps on when it ends on a question it asked as it started', async () => {
    const { registry, asleep, last, tick } = board();
    const { id } = await asleep();
    registry.wake(id);
    await tick(100);
    last().emitData(
      'Do you trust the files in this folder?\r\n❯ 1. Yes, I trust this folder\r\n  2. No, exit\r\n',
    );
    await tick(5000);
    last().emitExit(1);
    await tick(100);
    expect(registry.info(id)).toMatchObject({ status: 'asleep', notice: null });
    expect(registry.info(id).local).toBeUndefined();
    expect(registry.info(id).wakeFailed).toEqual(expect.any(String));
  });

  timed('does not start in a folder that is gone', async () => {
    const { registry, asleep, gone, tick, ptys } = board();
    const { id } = await asleep();
    gone.folder = true;
    registry.wake(id);
    await tick(100);
    expect(ptys).toHaveLength(1);
    expect(registry.info(id).wakeFailed).toMatch(/folder is gone/);
  });

  timed('wakes three at a time, and the next as one is up', async () => {
    const { registry, asleep, ptys, up, tick } = board();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await asleep()).id);
    registry.promptFlights(ids, 'go');
    await tick(1000);
    expect(ptys).toHaveLength(5 + 3);
    await up(ids[0] as string, ptys[5]);
    expect(ptys).toHaveLength(5 + 4);
    await up(ids[1] as string, ptys[6]);
    await up(ids[2] as string, ptys[7]);
    await up(ids[3] as string, ptys[8]);
    await up(ids[4] as string, ptys[9]);
    expect(ptys).toHaveLength(10);
    for (const pty of ptys.slice(5)) {
      expect(pty.writes.filter((w) => w.includes('go'))).toHaveLength(1);
    }
  });

  timed(
    'keeps what is typed in its tile while it wakes: a line sent, and one not sent',
    async () => {
      const { registry, asleep, up, last, typed, tick } = board();
      const { id } = await asleep();
      registry.attach(id, watcher());
      for (const key of 'fix it') registry.input(id, key);
      registry.input(id, '\r');
      await tick(100);
      await up(id);
      expect(typed(last(), 'fix it')).toBe(1);
      expect(last().writes.filter((w) => w === '\r')).toHaveLength(1);
    },
  );

  timed('ends like any flight when it is stopped', async () => {
    const { registry, asleep, ptys } = board();
    const { id } = await asleep();
    registry.stop(id);
    expect(registry.info(id)).toMatchObject({ status: 'exited', stopped: true });
    registry.remove(id);
    expect(registry.list()).toEqual([]);
    expect(ptys).toHaveLength(1);
  });

  timed('ignores a late hook of the program that was ended', async () => {
    const { registry, asleep, hook } = await (async () => {
      const b = board();
      const f = await b.asleep();
      return { ...b, ...f };
    })();
    void asleep;
    hook('UserPromptSubmit', { prompt: 'late' });
    expect(registry.list()[0]?.status).toBe('asleep');
  });

  timed(
    'comes back asleep after a restart, and wakes only for a prompt that was kept',
    async () => {
      const { registry, asleep, tick } = board();
      const { id } = await asleep();
      const kept = registry.sleepRecord(id) as SleepRecord;
      expect(kept).toMatchObject({ lastMessage: 'All done.\n\nThe second part.', unseen: true });
      const record = (more: Partial<SleepRecord>, as: string) =>
        ({
          ...{ id: as, cwd: CWD, args: [], sessionId: SESSION, name: null, savedAt: 1 },
          asleep: { ...kept, ...more },
        }) as unknown as FlightRecord & { asleep: SleepRecord };
      const next = board();
      const options = { resumeSessionId: SESSION, args: [] };
      next.registry.restoreAsleep(record({}, id), options);
      await tick(1000);
      expect(next.registry.info(id)).toMatchObject({
        ...{ status: 'asleep', sessionId: SESSION, hasConversation: true, unseen: true },
        ...{ lastMessage: kept.lastMessage, statusSince: kept.since },
      });
      expect(next.ptys).toHaveLength(0);
      expect(next.registry.sleepRecord(id)).toEqual(kept);
      const other = '11111111-1111-4111-8111-111111111111';
      next.registry.restoreAsleep(record({ prompt: 'run the tests' }, other), options);
      await tick(100);
      expect(next.ptys).toHaveLength(1);
      await next.up(other);
      expect(next.typed(next.last(), 'run the tests')).toBe(1);
    },
  );

  timed('answers a sender when the flight takes long to wake', async () => {
    const { registry, asleep, tick } = board();
    const { id } = await asleep();
    registry.promptFlights([id], 'go');
    const settled = registry.promptSettled(id);
    await tick(170_000);
    expect(await settled).toBe(STILL_WAKING);
    expect(registry.info(id).queued).toBe(true);
  });
});
