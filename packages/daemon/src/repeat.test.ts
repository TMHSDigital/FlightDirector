import type { FlightInfo, FlightStatus, Settings } from '@fd/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeJournal } from './changes.js';
import { RequestError } from './errors.js';
import { RepeatService } from './repeat.js';

const MIN = 60_000;
let now: number;
let flights: FlightInfo[];
let settings: Settings;
let typed: string[];
let drafting: boolean;
let asks: number;
let log: { text: string; outcome?: string }[];
let journal: ChangeJournal;
let repeat: RepeatService;

const flight = (id: string, status: FlightStatus, more: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: `C:\\repos\\${id}`,
  args: [],
  pid: 1,
  exit: null,
  status,
  statusSince: now,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: id,
  color: '#abcdef',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  ...more,
});

/**
 * Change the Assistant's status, with the hook Claude Code sends for it: UserPromptSubmit when a
 * turn starts working, Stop (or StopFailure, with an error) when it ends. `hooks: false` changes
 * the status alone, as the idle_prompt notification does while a question waits.
 */
function assistant(
  status: FlightStatus,
  more: Partial<FlightInfo> = {},
  { hooks = true }: { hooks?: boolean } = {},
) {
  const was = flights.find((f) => f.role === 'assistant')?.status;
  if (hooks && status === 'working' && was !== 'working' && was !== 'needs-you') {
    repeat.hook('me', { hook_event_name: 'UserPromptSubmit' });
  }
  if (
    hooks &&
    (status === 'done' || status === 'idle') &&
    (was === 'working' || was === 'needs-you')
  ) {
    repeat.hook('me', { hook_event_name: more.turnError ? 'StopFailure' : 'Stop' });
  }
  flights = flights.map((f) =>
    f.role === 'assistant' ? { ...f, status, statusSince: now, ...more } : f,
  );
  look();
}
/** Change a flight of the user's. */
function work(id: string, status: FlightStatus) {
  flights = flights.map((f) => (f.id === id ? { ...f, status, statusSince: now } : f));
  look();
}
function look() {
  journal.observe({ flights, missions: [], cards: [], asks: [] });
  repeat.flightsChanged();
}

function service() {
  return new RepeatService({
    flights: () => flights,
    missions: () => [],
    hasDraft: () => drafting,
    type: (id, text) => {
      const f = flights.find((x) => x.id === id);
      if (!f || f.exit || !['idle', 'done'].includes(f.status)) return false;
      typed.push(text);
      return true;
    },
    asksWaiting: () => asks,
    settings: {
      get: async () => settings,
      put: async (next) => {
        settings = next;
      },
    },
    journal,
    log: async (entry) => void log.push(entry),
    now: () => now,
  });
}

beforeEach(async () => {
  now = 1_000_000;
  flights = [flight('me', 'idle', { role: 'assistant' }), flight('a', 'working')];
  settings = {};
  typed = [];
  drafting = false;
  asks = 0;
  log = [];
  journal = new ChangeJournal({ now: () => now });
  repeat = service();
  await repeat.load();
  look();
});

describe('setting a repeat', () => {
  it('is kept in the settings, and refuses what cannot repeat', async () => {
    const state = await repeat.set({ action: 'needs-me', minutes: 15 });
    expect(state.repeat).toEqual({ action: 'needs-me', minutes: 15 });
    expect(settings.assistant?.repeat).toEqual({ action: 'needs-me', minutes: 15 });
    await expect(repeat.set({ action: 'nothing', minutes: 15 })).rejects.toThrow(RequestError);
    // A prompt left for the user to finish, and one with {repo} but no repo.
    await expect(repeat.set({ action: 'mission', minutes: 15 })).rejects.toThrow(/finish/);
    settings = { assistant: { quickActions: [{ name: 'Repo', prompt: 'Look at {repo}.' }] } };
    await expect(repeat.set({ action: 'Repo', minutes: 15 })).rejects.toThrow(/repo/);
    await repeat.set({ action: 'Repo', minutes: 15, repo: 'D:\\api' });
    expect(repeat.state().repeat?.repo).toBe('D:\\api');
  });

  it('stops, and is gone from the settings', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    const state = await repeat.stop();
    expect(state.repeat).toBeNull();
    expect(settings.assistant?.repeat).toBeUndefined();
  });
});

describe('firing', () => {
  it('types the prompt, the minutes, and the cursor to read from, when due and something changed', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(1);
    expect(typed[0]).toMatch(/^What needs me right now\?/);
    expect(typed[0]).toMatch(
      /Repeating every 15 minutes\. What changed since the last check: board_digest or changes_since with cursor \d+\.\)$/,
    );
    expect(repeat.state().lastAt).toBe(now);
    expect(repeat.state().nextAt).toBe(now + 15 * MIN);
    expect(log.at(-1)?.text).toMatch(/Typed "What needs me\?"/);
  });

  it('fills {repo} from the repeat', async () => {
    settings = { assistant: { quickActions: [{ name: 'Repo', prompt: 'Look at {repo} now.' }] } };
    await repeat.set({ action: 'Repo', minutes: 15, repo: 'D:\\api' });
    await repeat.tick();
    expect(typed[0]).toMatch(/^Look at D:\\api now\./);
  });

  it('never fires twice for one due time, and waits its minutes before the next', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    assistant('working');
    now += MIN;
    assistant('done');
    work('a', 'working');
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(1);
    now += 14 * MIN;
    await repeat.tick();
    expect(typed).toHaveLength(2);
  });

  it('waits while the Assistant is busy, asking, or being typed to, and fires once it is free', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    for (const block of [
      () => assistant('working'),
      () => assistant('needs-you'),
      () => {
        asks = 1;
      },
      () => {
        drafting = true;
      },
    ]) {
      block();
      await repeat.tick();
      expect(typed).toHaveLength(0);
      assistant('idle');
      asks = 0;
      drafting = false;
    }
    await repeat.tick();
    expect(typed).toHaveLength(1);
  });

  it('costs nothing when nothing changed and every idle flight is decided', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    await repeat.tick();
    expect(typed).toHaveLength(0);
    // A flight finishes; the check asks, and the user says leave it.
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(1);
    now += 1000;
    assistant('working');
    journal.followUp(['a'], 'leave');
    now += 1000;
    assistant('done');
    now += 15 * MIN;
    await repeat.tick();
    expect(typed).toHaveLength(1);
    // An action that is not a check fires on its time.
    await repeat.set({ action: 'today', minutes: 15 });
    await repeat.tick();
    expect(typed).toHaveLength(2);
  });

  it('fires once for a hundred flights going idle at once', async () => {
    flights = [
      flight('me', 'idle', { role: 'assistant' }),
      ...Array.from({ length: 100 }, (_, i) => flight(`f${i}`, 'working')),
    ];
    look();
    await repeat.set({ action: 'needs-me', minutes: 10 });
    flights = flights.map((f) => (f.role ? f : { ...f, status: 'done' as const }));
    look();
    await repeat.tick();
    await repeat.tick();
    expect(typed).toHaveLength(1);
  });

  it('pauses while the Assistant is off or stopped, and says why', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    settings = { ...settings, assistant: { ...settings.assistant, enabled: false } };
    await repeat.tick();
    expect(typed).toHaveLength(0);
    expect(repeat.state().paused).toMatch(/off/);
    settings = { ...settings, assistant: { ...settings.assistant, enabled: true } };
    assistant('exited', { exit: { exitCode: 0 } });
    await repeat.tick();
    expect(repeat.state().paused).toMatch(/stopped/);
    assistant('idle', { exit: null });
    await repeat.tick();
    expect(typed).toHaveLength(1);
  });

  it('waits, and says why, when the action was edited into one that cannot repeat', async () => {
    settings = { assistant: { quickActions: [{ name: 'Mine', prompt: 'Check the board.' }] } };
    await repeat.set({ action: 'Mine', minutes: 15 });
    settings = {
      assistant: {
        ...settings.assistant,
        quickActions: [{ name: 'Mine', prompt: 'Plan for ...' }],
      },
    };
    await repeat.tick();
    expect(typed).toHaveLength(0);
    expect(repeat.state().paused).toMatch(/finish/);
    settings = {
      assistant: {
        ...settings.assistant,
        quickActions: [{ name: 'Mine', prompt: 'Look at {flight}.' }],
      },
    };
    await repeat.tick();
    expect(repeat.state().paused).toMatch(/flight/);
  });

  it('stops for an action that was hidden or removed, and says why', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    settings = {
      ...settings,
      assistant: { ...settings.assistant, hiddenQuickActions: ['needs-me'] },
    };
    await repeat.tick();
    expect(typed).toHaveLength(0);
    expect(repeat.state().paused).toMatch(/hidden or removed/);
  });
});

describe('a turn the repeat started', () => {
  it('does not stall the repeat when the user stops it (#694)', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(1);
    assistant('working');
    // An Interrupt, not a Stop: only its status says that the turn is over.
    assistant('idle', {}, { hooks: false });
    now += 16 * MIN;
    work('a', 'working');
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(2);
  });

  it('runs at Limited until the user sends the Assistant something, questions answered in it included', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    expect(repeat.inRepeatTurn()).toBe(false);
    await repeat.tick();
    expect(repeat.inRepeatTurn()).toBe(true);
    now += 1000;
    assistant('working');
    expect(repeat.inRepeatTurn()).toBe(true);
    now += 1000;
    assistant('needs-you');
    expect(repeat.inRepeatTurn()).toBe(true);
    now += 1000;
    assistant('working');
    now += 1000;
    assistant('done');
    // Its own Stop is no proof: the Assistant holds its hook token and could post one itself.
    expect(repeat.inRepeatTurn()).toBe(true);
    repeat.userActed('me');
    expect(repeat.inRepeatTurn()).toBe(false);
  });

  it('stays at Limited when a message from the app joins a turn it started (#694)', () => {
    repeat.appTyped();
    assistant('working');
    repeat.userActed('me', true);
    expect(repeat.inRepeatTurn()).toBe(true);
    // The next one, once it rests, is a turn of the user's own.
    assistant('done');
    repeat.userActed('me');
    expect(repeat.inRepeatTurn()).toBe(false);
  });

  it('runs a turn a report note started at Limited too, until the user sends something (#534)', () => {
    expect(repeat.inRepeatTurn()).toBe(false);
    repeat.appTyped();
    expect(repeat.inRepeatTurn()).toBe(true);
    assistant('working');
    assistant('done');
    expect(repeat.inRepeatTurn()).toBe(true);
    repeat.userActed('me');
    expect(repeat.inRepeatTurn()).toBe(false);
  });

  it('says who started the turn the Assistant is in: the user, the repeat, or a report (#542)', async () => {
    const prompt = () => repeat.hook('me', { hook_event_name: 'UserPromptSubmit' });
    expect(repeat.assistantTurn()).toBeNull();
    repeat.userActed('me');
    prompt();
    expect(repeat.turnStartedBy()).toBe('user');
    expect(repeat.assistantTurn()).toEqual({ at: now, by: 'user' });
    repeat.appTyped();
    prompt();
    expect(repeat.turnStartedBy()).toBe('report');
    repeat.userActed('me');
    prompt();
    expect(repeat.turnStartedBy()).toBe('user');
    // The repeat holds back while the user has just written to the Assistant.
    now += 31_000;
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    prompt();
    expect(repeat.turnStartedBy()).toBe('repeat');
  });

  it("starts no turn on a UserPromptSubmit nobody the daemon saw sent (its own hook token's)", async () => {
    const prompt = () => repeat.hook('me', { hook_event_name: 'UserPromptSubmit' });
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    prompt();
    const turn = repeat.assistantTurn();
    expect(turn?.by).toBe('repeat');
    // The Assistant posts UserPromptSubmit itself, later in the same turn.
    now += 5000;
    prompt();
    prompt();
    expect(repeat.assistantTurn()).toEqual(turn);
    expect(repeat.turnStartedBy()).toBe('repeat');
    // Another flight's user turn is not the Assistant's.
    repeat.userActed('a');
    prompt();
    expect(repeat.assistantTurn()).toEqual(turn);
  });

  it('takes a prompt no one in the app typed, at rest with Remote Control, as from outside (#637)', () => {
    const prompt = () =>
      repeat.hook('me', { hook_event_name: 'UserPromptSubmit', prompt: 'what needs me?' });
    // Without Remote Control, no such turn: as before.
    prompt();
    expect(repeat.assistantTurn()).toBeNull();
    flights = flights.map((f) => (f.role === 'assistant' ? { ...f, remote: 'Home' } : f));
    prompt();
    expect(repeat.assistantTurn()).toEqual({ at: now, by: 'outside' });
    expect(log.at(-1)?.text).toBe('A message from outside the app (Remote Control), 14 characters');
    // Mid-turn, a prompt it could post itself is part of that turn.
    const turn = repeat.assistantTurn();
    assistant('working', {}, { hooks: false });
    now += 1000;
    prompt();
    expect(repeat.assistantTurn()).toEqual(turn);
  });

  it('keeps the Limited a repeat set through a turn from outside (#637)', async () => {
    flights = flights.map((f) => (f.role === 'assistant' ? { ...f, remote: 'Home' } : f));
    repeat.appTyped();
    repeat.hook('me', { hook_event_name: 'UserPromptSubmit' });
    assistant('working', {}, { hooks: false });
    assistant('done', {}, { hooks: false });
    repeat.hook('me', { hook_event_name: 'Stop' });
    repeat.hook('me', { hook_event_name: 'UserPromptSubmit' });
    expect(repeat.turnStartedBy()).toBe('outside');
    expect(repeat.inRepeatTurn()).toBe(true);
  });

  it('holds a note while the user has just written to the Assistant (#534)', () => {
    expect(repeat.busyForNote()).toBe(false);
    repeat.userActed('me');
    expect(repeat.busyForNote()).toBe(true);
    now += 31_000;
    expect(repeat.busyForNote()).toBe(false);
  });

  it('stays Limited while a question waits, whatever its status says', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    assistant('working');
    // It asks a question; a minute of waiting: idle_prompt shows it as done, but the turn is not over.
    assistant('needs-you', {}, { hooks: false });
    now += 2 * MIN;
    assistant('done', {}, { hooks: false });
    expect(repeat.inRepeatTurn()).toBe(true);
    // Nor does the repeat type into it.
    now += 15 * MIN;
    work('a', 'working');
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(1);
    // The user answers "approve it": the turn goes on, still at Limited.
    assistant('working', {}, { hooks: false });
    expect(repeat.inRepeatTurn()).toBe(true);
    assistant('done');
    expect(repeat.inRepeatTurn()).toBe(true);
    repeat.userActed('me');
    expect(repeat.inRepeatTurn()).toBe(false);
  });

  it('ends its turn for the schedule when Esc ends it with no Stop, and stays Limited (#417)', async () => {
    await repeat.set({ action: 'today', minutes: 15 });
    await repeat.tick();
    expect(typed).toHaveLength(1);
    assistant('working');
    // Esc: no Stop; a minute later idle_prompt shows it as done.
    now += MIN;
    assistant('done', {}, { hooks: false });
    expect(repeat.inRepeatTurn()).toBe(true);
    now += 15 * MIN;
    await repeat.tick();
    expect(typed).toHaveLength(2);
    expect(repeat.state().paused).toBeNull();
  });

  it('stays Limited however long the prompt takes to start a turn: it never fails open', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    now += 30 * MIN;
    expect(repeat.inRepeatTurn()).toBe(true);
    // A Stop with no turn of its own started is not its end.
    repeat.hook('me', { hook_event_name: 'Stop' });
    expect(repeat.inRepeatTurn()).toBe(true);
  });

  it('stays Limited when the user stops the repeat in the middle of its turn', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    assistant('working');
    await repeat.stop();
    expect(repeat.inRepeatTurn()).toBe(true);
    assistant('done');
    expect(repeat.inRepeatTurn()).toBe(true);
    repeat.userActed('me');
    expect(repeat.inRepeatTurn()).toBe(false);
  });

  it('ends when the Assistant exits', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    assistant('exited', { exit: { exitCode: 1 } }, { hooks: false });
    expect(repeat.inRepeatTurn()).toBe(false);
  });

  it("never hears another flight's hooks as its own", async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    repeat.hook('a', { hook_event_name: 'UserPromptSubmit' });
    repeat.hook('a', { hook_event_name: 'Stop' });
    expect(repeat.inRepeatTurn()).toBe(true);
    // Nor what the user sends another flight.
    repeat.userActed('a');
    expect(repeat.inRepeatTurn()).toBe(true);
  });

  it('stays Limited through hooks posted in the middle of its turn', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    repeat.hook('me', { hook_event_name: 'UserPromptSubmit' });
    repeat.hook('me', { hook_event_name: 'Stop' });
    repeat.hook('me', { hook_event_name: 'UserPromptSubmit' });
    repeat.hook('me', { hook_event_name: 'StopFailure' });
    expect(repeat.inRepeatTurn()).toBe(true);
  });

  it('never types just after the user sent the Assistant something, so their turn is theirs', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    // Enter in the Assistant's tile: its status says idle until Claude takes the prompt.
    repeat.userActed('me');
    await repeat.tick();
    expect(typed).toHaveLength(0);
    now += MIN;
    await repeat.tick();
    expect(typed).toHaveLength(1);
    expect(repeat.inRepeatTurn()).toBe(true);
  });

  it('pauses the repeat when it ends on an error, and resumes after a turn that does not', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    now += 1000;
    assistant('working');
    now += 1000;
    assistant('done', { turnError: 'Usage limit reached' });
    expect(repeat.state().paused).toMatch(/Usage limit reached/);
    now += 15 * MIN;
    work('a', 'working');
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(1);
    // The user's own turn, without an error, lifts it.
    assistant('working', { turnError: undefined });
    now += 1000;
    assistant('done', { turnError: undefined });
    expect(repeat.state().paused).toBeNull();
    await repeat.tick();
    expect(typed).toHaveLength(2);
  });

  it('can be resumed by the user', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    await repeat.tick();
    assistant('working');
    now += 1000;
    assistant('done', { turnError: 'Outage' });
    expect(repeat.state().paused).toMatch(/Outage/);
    expect(repeat.resume().paused).toBeNull();
  });
});

describe('after a restart', () => {
  it('waits for the user to keep it, and never fires before', async () => {
    settings = { assistant: { repeat: { action: 'needs-me', minutes: 15 } } };
    repeat = service();
    await repeat.load();
    expect(repeat.state()).toMatchObject({
      repeat: null,
      pending: { action: 'needs-me', minutes: 15 },
    });
    work('a', 'done');
    await repeat.tick();
    expect(typed).toHaveLength(0);
    await repeat.confirm(true);
    expect(repeat.state().pending).toBeNull();
    await repeat.tick();
    expect(typed).toHaveLength(1);
  });

  it('stops for good when the user says stop', async () => {
    settings = { assistant: { repeat: { action: 'needs-me', minutes: 15 } } };
    repeat = service();
    await repeat.load();
    await repeat.confirm(false);
    expect(repeat.state()).toMatchObject({ repeat: null, pending: null });
    expect(settings.assistant?.repeat).toBeUndefined();
  });

  it('gives a settings save the repeat it holds, never the one sent', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    expect(repeat.saved()).toEqual({ action: 'needs-me', minutes: 15 });
    await repeat.stop();
    expect(repeat.saved()).toBeUndefined();
  });
});

describe('saving and timers (#478)', () => {
  const failing = () =>
    new RepeatService({
      flights: () => flights,
      missions: () => [],
      hasDraft: () => false,
      type: () => true,
      asksWaiting: () => 0,
      settings: {
        get: async () => settings,
        put: async () => {
          throw new Error('disk full');
        },
      },
      journal,
      log: async () => undefined,
      now: () => now,
    });

  it('changes nothing when the repeat cannot be saved', async () => {
    const r = failing();
    await expect(r.set({ action: 'needs-me', minutes: 15 })).rejects.toThrow('disk full');
    expect(r.state().repeat).toBeNull();
    // One in force stays in force when stopping it cannot be saved.
    await repeat.set({ action: 'needs-me', minutes: 15 });
    const kept = repeat.state().repeat;
    const stop = new RepeatService({
      flights: () => flights,
      missions: () => [],
      hasDraft: () => false,
      type: () => true,
      asksWaiting: () => 0,
      settings: { get: async () => settings, put: async () => Promise.reject(new Error('no')) },
      journal,
      log: async () => undefined,
      now: () => now,
    });
    await stop.load();
    await stop.confirm(true);
    await expect(stop.stop()).rejects.toThrow('no');
    expect(stop.state().repeat).toEqual(kept);
  });

  it('cancels its first look when disposed, and when stopped', async () => {
    vi.useFakeTimers();
    try {
      const r = service();
      r.start();
      const tick = vi.spyOn(r, 'tick');
      await r.set({ action: 'needs-me', minutes: 15 });
      r.dispose();
      vi.advanceTimersByTime(2000);
      expect(tick).not.toHaveBeenCalled();
      r.start();
      await r.set({ action: 'needs-me', minutes: 15 });
      await r.stop();
      vi.advanceTimersByTime(2000);
      expect(tick).not.toHaveBeenCalled();
      r.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fire a repeat stopped while it read the settings', async () => {
    await repeat.set({ action: 'needs-me', minutes: 15 });
    work('a', 'done');
    let hold: Promise<void> | null = null;
    const slow = new RepeatService({
      flights: () => flights,
      missions: () => [],
      hasDraft: () => false,
      type: (_id, text) => {
        typed.push(text);
        return true;
      },
      asksWaiting: () => 0,
      settings: {
        get: async () => {
          if (hold) await hold;
          return settings;
        },
        put: async (next) => {
          settings = next;
        },
      },
      journal,
      log: async () => undefined,
      now: () => now,
    });
    await slow.load();
    await slow.confirm(true);
    let release: () => void = () => {};
    hold = new Promise<void>((go) => {
      release = go;
    });
    const pending = slow.tick();
    // A second tick while the first runs does nothing.
    await slow.tick();
    hold = null;
    await slow.stop();
    release();
    await pending;
    expect(typed).toEqual([]);
  });
});
