import path from 'node:path';
import type { FlightInfo, MissionInfo } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectId } from './app-board.js';
import { promptOf } from './app-steer.js';
import { pairedApp } from './connected-app.fixture.js';

const undo: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of undo.splice(0).reverse()) await step();
});

async function setUp({ on = true } = {}) {
  const t = await pairedApp(undo, { on: false });
  if (on) expect((await t.turn(true, 'steers')).status).toBe(200);
  let n = 0;
  /** Ask for something, as an app does; resolves to the reply, with the id it was asked under. */
  const steer = async (what: Record<string, unknown>, id = `r-${++n}`, link = t.link) => {
    link.send({ type: 'steer', id, heard: 'as heard', voice: 'user', ...what });
    for (;;) {
      const reply = await link.next('steered');
      if (!reply) throw new Error('the connection closed');
      if (reply.id === id) return reply;
    }
  };
  /** A flight at rest, or in a turn. */
  const flight = async (status: 'idle' | 'working', more: object = {}) => {
    const { id } = t.registry.create(t.project, { name: 'checkout', ...more });
    await t.hook(id, { hook_event_name: 'SessionStart' });
    if (status === 'working') await t.hook(id, { hook_event_name: 'UserPromptSubmit' });
    return id;
  };
  const typed = (id: string) => t.ptys.get(id)?.typed ?? [];
  const pastes = (id: string) =>
    typed(id).flatMap((d) => (d.startsWith('\u001b[200~') ? [d.slice(6, -6)] : []));
  /** Claude Code ends a turn on Esc. */
  const endsOnEsc = (id: string) => {
    const at = typed(id).length;
    return vi
      .waitFor(() => expect(typed(id).slice(at)).toContain('\u001b'))
      .then(() => t.hook(id, { hook_event_name: 'Stop' }));
  };
  const folder = (dir = t.project) => projectId(t.apps.secret, dir);
  return { ...t, steer, flight, typed, pastes, endsOnEsc, folder };
}

describe('flights by voice (#716)', () => {
  it('tells a flight at rest the words, once, and says and lists what was done', async () => {
    const t = await setUp();
    const id = await t.flight('idle');
    const ask = { do: 'tell', flight: id, text: 'also run the tests' };
    const done = {
      ...{ type: 'steered', id: 'a', result: 'done', flight: id },
      say: 'Told checkout: also run the tests.',
    };
    expect(await t.steer(ask, 'a')).toEqual(done);
    expect(t.pastes(id)).toEqual(['also run the tests']);
    expect(t.typed(id).at(-1)).toBe('\r');
    // Sent again after a broken connection: said again, not done again.
    t.link.socket.destroy();
    await vi.waitFor(() => expect(t.apps.state().apps[0]?.connected).toBe(false));
    const link = await t.connect();
    expect(link.hello.steers).toBe('on');
    expect(await t.steer(ask, 'a', link)).toEqual(done);
    expect(await t.steer({ do: 'end', flight: id }, 'a', link)).toMatchObject({
      result: 'refused',
    });
    expect(t.pastes(id)).toHaveLength(1);
    expect(await t.list()).toEqual([
      {
        ...{ at: expect.any(Number), app: 'Helper', text: 'a message to checkout' },
        ...{ read: done.say, heard: 'as heard', voice: 'user' },
      },
    ]);
  });

  it('holds the words while the flight works, and takes back only those', async () => {
    const t = await setUp();
    const id = await t.flight('working');
    t.registry.promptFlights([id], 'my own words', true);
    const held = await t.steer({ do: 'tell', flight: id, text: 'then deploy it' }, 'a');
    expect(held).toMatchObject({
      ...{ result: 'held', say: 'Checkout gets this when it is free: then deploy it.' },
    });
    expect(await t.steer({ do: 'undo', of: 'other' })).toMatchObject({ result: 'gone' });
    expect(await t.steer({ do: 'undo', of: 'a' })).toMatchObject({
      ...{ result: 'done', say: 'Took it back. checkout does not get it.' },
    });
    expect(await t.steer({ do: 'undo', of: 'a' })).toMatchObject({ result: 'gone' });
    await t.hook(id, { hook_event_name: 'Stop' });
    await vi.waitFor(() => expect(t.pastes(id)).toEqual(['my own words']));
  });

  it('"never mind" stops the turn the words began, and no later one', async () => {
    const t = await setUp();
    const id = await t.flight('idle');
    await t.steer({ do: 'tell', flight: id, text: 'run it' }, 'a');
    // Claude Code can say more than once that it took a prompt.
    await t.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'run it' });
    await t.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'run it' });
    const ended = t.endsOnEsc(id);
    expect(await t.steer({ do: 'undo', of: 'a' })).toMatchObject({
      ...{ result: 'done', say: 'Took it back. checkout has stopped.' },
    });
    await ended;

    await t.steer({ do: 'tell', flight: id, text: 'run it' }, 'b');
    await t.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'run it' });
    await t.hook(id, { hook_event_name: 'Stop' });
    // The user's own next prompt.
    await t.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'my own' });
    const before = t.typed(id).length;
    expect(await t.steer({ do: 'undo', of: 'b' })).toMatchObject({ result: 'gone' });
    expect(t.typed(id)).toHaveLength(before);

    // Held beside the user's own, both went in together.
    t.registry.promptFlights([id], 'and mine', true);
    await t.steer({ do: 'tell', flight: id, text: 'run it' }, 'c');
    await t.hook(id, { hook_event_name: 'Stop' });
    const both = 'and mine\n\nrun it';
    await vi.waitFor(() => expect(t.pastes(id).at(-1)).toBe(both));
    await t.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: both });
    expect(await t.steer({ do: 'undo', of: 'c' })).toMatchObject({
      ...{ result: 'gone', say: expect.stringContaining('with other messages') },
    });
  });

  it('starts a flight in a folder of the list, and "never mind" ends it', async () => {
    const t = await setUp();
    await t.recent.add(t.project);
    const text = 'fix the login page';
    const started = await t.steer({ do: 'start', folder: t.folder(), text }, 'a');
    expect(started).toMatchObject({
      ...{ result: 'done', say: 'Started a flight in shop: fix the login page.' },
    });
    const info = t.registry.info(started.flight);
    expect(info).toMatchObject({ cwd: t.project, args: [], worktree: null, promptPending: true });
    expect(await t.steer({ do: 'undo', of: 'a' })).toMatchObject({ result: 'done' });
    await vi.waitFor(() => expect(t.registry.info(started.flight).exit).not.toBeNull());
    expect(t.pastes(started.flight)).toEqual([]);
    const empty = await t.steer({ do: 'start', folder: t.folder() });
    expect(empty.say).toBe('Started a flight in shop.');
    // Only the list's own folders, by their ids.
    const other = t.folder(path.join(t.dir, 'other'));
    expect(await t.steer({ do: 'start', folder: other })).toMatchObject({ result: 'gone' });
  });

  it('stops what a flight does and leaves it open, or ends it', async () => {
    const t = await setUp();
    const id = await t.flight('working', { handsOff: true });
    const ended = t.endsOnEsc(id);
    expect(await t.steer({ do: 'stop', flight: id })).toMatchObject({
      ...{ result: 'done', say: 'Stopped what checkout was doing. It stays open.' },
    });
    await ended;
    expect(t.registry.info(id).exit).toBeNull();
    expect(await t.steer({ do: 'stop', flight: id })).toMatchObject({ result: 'gone' });
    expect(await t.steer({ do: 'end', flight: id })).toMatchObject({
      ...{ result: 'done', say: expect.stringMatching(/^Ended checkout\./) },
    });
    await vi.waitFor(() => expect(t.registry.info(id)).toMatchObject({ status: 'exited' }));
    expect(await t.steer({ do: 'end', flight: id })).toMatchObject({ result: 'gone' });
  });

  it('tells nothing to a flight that waits for an answer, a mission, or the Assistant', async () => {
    const t = await setUp();
    const id = await t.flight('working');
    const held = t.hook(id, {
      ...{ hook_event_name: 'PermissionRequest', tool_name: 'Bash' },
      tool_input: { command: 'npm test' },
    });
    held.catch(() => {}); // Still held when the test ends: the server cuts it off.
    await vi.waitFor(() => expect(t.registry.info(id).status).toBe('needs-you'));
    const tell = { do: 'tell', flight: id, text: 'go on' };
    expect(await t.steer(tell)).toMatchObject({
      ...{ result: 'refused', say: 'Checkout waits for your answer first.' },
    });
    const real = t.registry.info(id);
    for (const role of ['assistant', 'director'] as const) {
      vi.spyOn(t.registry, 'find').mockReturnValue({ ...real, role } as FlightInfo);
      for (const what of [tell, { do: 'stop', flight: id }, { do: 'end', flight: id }]) {
        expect(await t.steer(what)).toMatchObject({ result: 'refused' });
      }
    }
    expect(t.typed(id)).toEqual([]);
    expect((await t.list())[0]).toMatchObject({ refused: expect.stringMatching(/not steered/) });
  });

  it('is off until the user turns it on, apart from the answers, and off again at once', async () => {
    const t = await setUp({ on: false });
    expect(t.link.hello.steers).toBe('off');
    await t.turn(true);
    const id = await t.flight('idle');
    const tell = { do: 'tell', flight: id, text: 'go on' };
    expect(await t.steer(tell)).toMatchObject({ result: 'off' });
    await t.turn(true, 'steers');
    expect(await t.link.next('steers')).toEqual({ type: 'steers', on: true });
    // Off between the request and the start itself.
    await t.recent.add(t.project);
    const list = t.recent.list.bind(t.recent);
    vi.spyOn(t.recent, 'list').mockImplementation(async () => {
      await t.apps.setSwitch(t.app.id, 'steers', false);
      return list();
    });
    const flights = t.registry.list().length;
    expect(await t.steer({ do: 'start', folder: t.folder() })).toMatchObject({ result: 'off' });
    expect(t.registry.list()).toHaveLength(flights);
    expect(await t.steer(tell)).toMatchObject({ result: 'off' });
    expect(t.typed(id)).toEqual([]);
  });
});

describe('a flight asleep (#641)', () => {
  it('is woken by what the user says', async () => {
    const t = await setUp();
    const id = await t.flight('idle');
    await t.hook(id, {
      ...{ hook_event_name: 'UserPromptSubmit', prompt: 'x' },
      session_id: 'deadbeef-0000-4000-8000-000000000001',
    });
    await t.hook(id, { hook_event_name: 'Stop', last_assistant_message: 'Done.' });
    t.registry.sleep(id);
    expect(await t.steer({ do: 'tell', flight: id, text: 'run the tests' })).toMatchObject({
      result: 'held',
      say: 'Checkout was asleep. It wakes up and gets this: run the tests.',
    });
    expect(t.registry.info(id)).toMatchObject({ waking: true, queued: true });
  });
});

describe('promptOf', () => {
  it('never makes a command of the words, and refuses what does not show', () => {
    expect(promptOf(' run the tests ')).toBe('run the tests');
    expect(promptOf('/clear')).toBe('By voice: /clear');
    expect(promptOf('\ufe0f !dir')).toBe('By voice: !dir');
    expect(promptOf('# note')).toBe('By voice: # note');
    // Enter after it would make a new line.
    expect(promptOf('in C:\\')).toBe('in C:');
    expect(promptOf('  \\ ')).toBeNull();
    expect(promptOf('go\u202e on')).toBeNull();
  });
});

it('knows a mission flight by its mission', async () => {
  const { theirs } = await import('./app-board.js');
  const f = { constellation: { id: 'm', name: 'm' } } as FlightInfo;
  expect(theirs(f, [{ id: 'm' }] as MissionInfo[])).toMatch(/mission/);
  expect(theirs(f, [])).toBeNull();
});
