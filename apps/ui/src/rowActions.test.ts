import type { FlightInfo } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  abandonConfirm,
  asksFirst,
  directFlightActions,
  finished,
  flightActionGroups,
  flightConfirm,
  missionActionGroups,
  shortcutAction,
} from './rowActions';

const flight = (over: Partial<FlightInfo> = {}): FlightInfo => ({
  id: 'f1',
  cwd: 'C:\\Users\\Jane Doe\\shop',
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: null,
  color: '#4e94ce',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  ...over,
});
const loose = { popped: false, inMission: false };
const exit = { exitCode: 0 };
const worktree = {
  repo: 'C:/Users/Jane Doe/shop',
  path: 'C:/Users/Jane Doe/.flights/shop/api',
  branch: 'fd/api',
};
const ids = (groups: { id: string }[][]) => groups.map((g) => g.map((a) => a.id));

describe('flightActionGroups', () => {
  it('gives a running flight Pop out, then Rename, Save as launch and Mute, with Stop last', () => {
    expect(ids(flightActionGroups(flight({ status: 'working' }), loose))).toEqual([
      ['popOut', 'place'],
      ['rename', 'saveAsLaunch', 'handOff', 'move', 'mute', 'handsOff'],
      ['stop'],
    ]);
  });

  it('offers Continue at on a flight the usage limit stopped, then Cancel continue (#363)', () => {
    const limited = flight({ status: 'done', limit: { resetAt: 1 } });
    expect(ids(flightActionGroups(limited, loose))[0]).toContain('continueAt');
    const scheduled = flight({ status: 'done', limit: { resetAt: 1 }, continueAt: 5 });
    const all = ids(flightActionGroups(scheduled, loose)).flat();
    expect(all).not.toContain('continueAt');
    expect(all).toContain('cancelContinue');
    expect(ids(flightActionGroups(flight({ status: 'done' }), loose)).flat()).not.toContain(
      'continueAt',
    );
  });

  it('offers Cancel queued prompt while one waits for the turn to end (#344)', () => {
    expect(ids(flightActionGroups(flight({ status: 'working', queued: true }), loose))[1]).toEqual([
      'rename',
      'saveAsLaunch',
      'handOff',
      'move',
      'cancelQueued',
      'mute',
      'handsOff',
    ]);
    const exited = flight({ status: 'exited', queued: true, exit: { exitCode: 0 } });
    expect(ids(flightActionGroups(exited, loose)).flat()).not.toContain('cancelQueued');
  });

  it('offers Stop and close to a done or idle flight in no mission (#247)', () => {
    for (const status of ['done', 'idle'] as const) {
      expect(ids(flightActionGroups(flight({ status }), loose))[2]).toEqual(['stopClose', 'stop']);
    }
    const inMission = { popped: false, inMission: true };
    expect(ids(flightActionGroups(flight({ status: 'done' }), inMission)).flat()).not.toContain(
      'stopClose',
    );
    for (const status of ['working', 'needs-you', 'starting'] as const) {
      expect(ids(flightActionGroups(flight({ status }), loose)).flat()).not.toContain('stopClose');
    }
    expect(asksFirst('stopClose')).toBe(true);
    expect(flightConfirm(flight({ worktree }), 'stopClose')).toEqual({
      question: 'Stop and close?',
      detail:
        'Stop shop and remove it from the list? Undo brings it back, stopped, for a few seconds after. Its worktree stays.',
    });
  });

  it('offers Unmute for a muted flight and no Pop out for one already popped out', () => {
    const groups = flightActionGroups(flight({ muted: true, status: 'working' }), {
      ...loose,
      popped: true,
    });
    expect(ids(groups)).toEqual([
      ['rename', 'saveAsLaunch', 'handOff', 'move', 'mute', 'handsOff'],
      ['stop'],
    ]);
    expect(groups[0]?.find((a) => a.id === 'mute')).toMatchObject({
      label: 'Unmute',
      pressed: true,
    });
  });

  it('offers Send first prompt only while hooks are missing and the prompt waits', () => {
    const waiting = flight({ hooksMissing: true, promptPending: true });
    expect(ids(flightActionGroups(waiting, loose))[0]).toEqual(['sendPrompt', 'popOut', 'place']);
    const curl = flight({ sessionStartMissing: true, promptPending: true });
    expect(ids(flightActionGroups(curl, loose))[0]).toEqual(['sendPrompt', 'popOut', 'place']);
    expect(ids(flightActionGroups(flight({ promptPending: true }), loose))[0]).toEqual([
      'popOut',
      'place',
    ]);
  });

  it('gives an exited flight Resume with a conversation, Start again without, and Close last', () => {
    const resumable = flight({ exit, hasConversation: true, sessionId: 's1' });
    expect(ids(flightActionGroups(resumable, loose))).toEqual([
      ['resume', 'place'],
      ['rename', 'saveAsLaunch', 'handOff', 'move', 'handsOff'],
      ['close'],
    ]);
    expect(ids(flightActionGroups(flight({ exit }), loose))).toEqual([
      ['restart', 'place'],
      ['rename', 'saveAsLaunch', 'handOff', 'move', 'handsOff'],
      ['close'],
    ]);
  });

  it('adds Remove worktree after Close, and only Close once the worktree is gone', () => {
    const exited = flight({ exit, worktree });
    expect(ids(flightActionGroups(exited, loose)).at(-1)).toEqual(['close', 'removeWorktree']);
    const removed = flight({ exit, worktree, worktreeRemoved: true });
    expect(ids(flightActionGroups(removed, loose))).toEqual([['place'], ['rename'], ['close']]);
  });

  it("keeps a mission flight's name", () => {
    const at = { popped: false, inMission: true };
    expect(ids(flightActionGroups(flight(), at))).toEqual([
      ['popOut', 'place'],
      ['mute', 'handsOff'],
      ['stop'],
    ]);
    expect(ids(flightActionGroups(flight({ exit }), at))).toEqual([
      ['restart', 'place'],
      ['handsOff'],
      ['close'],
    ]);
  });

  it("offers Hands off, marked as the user's alone, to every flight but the Assistant and the sign-in (#538)", () => {
    const item = (f: FlightInfo) =>
      flightActionGroups(f, loose)
        .flat()
        .find((a) => a.id === 'handsOff');
    expect(item(flight())).toMatchObject({
      label: 'Hands off for the Assistant',
      pressed: false,
      protect: true,
    });
    expect(item(flight({ handsOff: true }))).toMatchObject({
      label: 'Let the Assistant act on it',
      pressed: true,
      protect: true,
    });
    expect(item(flight({ role: 'assistant' }))).toBeUndefined();
    expect(item(flight({ signIn: true }))).toBeUndefined();
    expect(item(flight({ exit, worktree, worktreeRemoved: true }))).toBeUndefined();
  });
});

describe('asleep (#641)', () => {
  const talked = { sessionId: 'deadbeef', hasConversation: true };
  const offered = (over: Partial<FlightInfo>, at = loose) =>
    ids(flightActionGroups(flight(over), at)).flat();

  it('offers Sleep for a flight at rest that has a conversation', () => {
    expect(offered(talked)).toContain('sleep');
    expect(offered({ ...talked, status: 'done' })).toContain('sleep');
    for (const no of [
      { ...talked, status: 'working' as const },
      { ...talked, queued: true },
      { ...talked, continueAt: 1 },
      { ...talked, role: 'assistant' as const },
      {},
    ]) {
      expect(offered(no)).not.toContain('sleep');
    }
    expect(offered(talked, { popped: false, inMission: true })).not.toContain('sleep');
  });

  it('offers Wake and Stop on its row, and Start again only when it cannot wake', () => {
    const asleep = flight({ ...talked, status: 'asleep' });
    const direct = (f: FlightInfo) =>
      directFlightActions(flightActionGroups(f, loose)).map((a) => a.id);
    expect(direct(asleep)).toEqual(['wake', 'stop']);
    expect(direct({ ...asleep, wakeFailed: 'gone' })).toEqual(['wake', 'restart', 'stop']);
    expect(direct({ ...asleep, waking: true })).toEqual(['stop']);
    expect(offered({ ...talked, status: 'asleep' })).not.toContain('sleep');
  });

  it('is cleared with the finished, unless it has something to do', () => {
    expect(finished(flight({ status: 'asleep' }))).toBe(true);
    expect(finished(flight({ status: 'asleep', queued: true }))).toBe(false);
    expect(finished(flight({ status: 'asleep', waking: true }))).toBe(false);
  });
});

describe('Save as launch on a row (#443)', () => {
  const constellation = { id: '11111111-1111-4111-8111-111111111111', name: 'Refunds' };
  const offered = (f: FlightInfo) =>
    flightActionGroups(f, loose)
      .flat()
      .find((a) => a.id === 'saveAsLaunch');

  it('is offered to an ordinary flight, running or ended, opening Launch filled in with it', () => {
    expect(offered(flight({ status: 'working' }))).toMatchObject({
      label: 'Save as launch...',
      title: 'Open Launch filled in with this flight, ready to save as a launch',
    });
    expect(offered(flight({ exit: { exitCode: 0 } }))).toBeDefined();
  });

  it('is left out for the Assistant, a Director, a member, the sign-in flight, and a removed worktree', () => {
    expect(offered(flight({ role: 'assistant' }))).toBeUndefined();
    expect(offered(flight({ role: 'director', constellation }))).toBeUndefined();
    expect(offered(flight({ constellation }))).toBeUndefined();
    expect(offered(flight({ signIn: true }))).toBeUndefined();
    expect(
      offered(flight({ exit: { exitCode: 0 }, worktree, worktreeRemoved: true })),
    ).toBeUndefined();
    // A mission's flights keep theirs, as they keep their names.
    const inMission = { popped: false, inMission: true };
    expect(
      flightActionGroups(flight({ constellation }), inMission)
        .flat()
        .some((a) => a.id === 'saveAsLaunch'),
    ).toBe(false);
  });
});

describe('directFlightActions', () => {
  it('keeps Stop on a running flight and Resume or Start again on an exited one', () => {
    const direct = (f: FlightInfo) =>
      directFlightActions(flightActionGroups(f, loose)).map((a) => a.id);
    expect(direct(flight())).toEqual(['stop']);
    expect(direct(flight({ exit, hasConversation: true, sessionId: 's1' }))).toEqual(['resume']);
    expect(direct(flight({ exit }))).toEqual(['restart']);
    expect(direct(flight({ exit, worktree, worktreeRemoved: true }))).toEqual([]);
  });
});

describe('shortcutAction', () => {
  it('renames with F2, unless the flight is in a mission', () => {
    expect(shortcutAction(flightActionGroups(flight(), loose), 'F2')).toBe('rename');
    expect(
      shortcutAction(flightActionGroups(flight(), { popped: false, inMission: true }), 'F2'),
    ).toBeNull();
  });

  it('closes with Delete a flight that has ended, and stops and closes a finished one', () => {
    expect(shortcutAction(flightActionGroups(flight({ exit }), loose), 'Delete')).toBe('close');
    expect(shortcutAction(flightActionGroups(flight(), loose), 'Delete')).toBe('stopClose');
    const working = flight({ status: 'working' });
    expect(shortcutAction(flightActionGroups(working, loose), 'Delete')).toBeNull();
  });

  it('has no other keys', () => {
    expect(shortcutAction(flightActionGroups(flight({ exit }), loose), 'Backspace')).toBeNull();
  });
});

describe('what asks first', () => {
  it('is Stop and Remove worktree; Close offers Undo instead', () => {
    const all = ['resume', 'restart', 'sendPrompt', 'popOut', 'rename', 'mute'] as const;
    expect(asksFirst('stop')).toBe(true);
    expect(asksFirst('removeWorktree')).toBe(true);
    expect(asksFirst('close')).toBe(false);
    expect(all.some(asksFirst)).toBe(false);
  });

  it('asks about Stop in a word, and says mid-turn only for a working flight', () => {
    expect(flightConfirm(flight(), 'stop')).toEqual({
      question: 'Stop?',
      detail: 'Stop shop? You can resume it from the flight list.',
    });
    expect(flightConfirm(flight({ status: 'working', name: 'api' }), 'stop').detail).toBe(
      'Stop api? It is working now and stops mid-turn. You can resume it from the flight list.',
    );
  });

  it('names the folder and the branch that is kept for Remove worktree', () => {
    const asked = flightConfirm(flight({ exit, worktree }), 'removeWorktree');
    expect(asked.question).toBe('Remove worktree?');
    expect(asked.detail).toBe(
      'Delete the worktree folder C:/Users/Jane Doe/.flights/shop/api of shop? The branch fd/api is kept. If it has uncommitted changes, you are asked again before they are lost.',
    );
  });

  it('says what Abandon does to a mission', () => {
    const asked = abandonConfirm({ name: 'Checkout', base: 'main' });
    expect(asked.question).toBe('Abandon?');
    expect(asked.detail).toMatch(/^Abandon the mission Checkout\? .* Nothing lands on main\./);
  });
});

describe('missionActionGroups', () => {
  const working = { phase: 'working' as const, base: 'main' };
  const landed = { phase: 'landed' as const, base: 'main' };

  it('offers Abandon until the mission is over, and Close mission for its exited flights (#668)', () => {
    const groups = missionActionGroups(working, { collapsed: false, closable: 2 });
    expect(ids(groups)).toEqual([
      ['open', 'collapse'],
      ['abandon', 'close'],
    ]);
    expect(groups[0]?.[1]?.label).toBe('Collapse');
    expect(
      ids(
        missionActionGroups({ ...working, phase: 'stopped' }, { collapsed: false, closable: 0 }),
      ).at(-1),
    ).toEqual(['abandon']);
  });

  it('offers Close mission once it is over and has exited flights', () => {
    const groups = missionActionGroups(landed, { collapsed: true, closable: 3 });
    expect(ids(groups)).toEqual([['open', 'collapse'], ['close']]);
    expect(groups[0]?.[1]?.label).toBe('Show flights');
    expect(ids(missionActionGroups(landed, { collapsed: true, closable: 0 }))).toEqual([
      ['open', 'collapse'],
    ]);
    expect(
      ids(missionActionGroups({ ...landed, phase: 'abandoned' }, { collapsed: true, closable: 1 })),
    ).toEqual([['open', 'collapse'], ['close']]);
  });
});

describe('Sign in on a flight (#335)', () => {
  const at = { popped: false, inMission: false };

  it('comes first, as a button, when its turn failed for want of a sign-in', () => {
    const signedOut = flight({
      status: 'done',
      signedOut: true,
      turnError: 'Claude Code is not signed in',
    });
    const groups = flightActionGroups(signedOut, at);
    expect(groups[0]?.[0]?.id).toBe('signIn');
    expect(directFlightActions(groups).map((a) => a.id)).toEqual(['signIn', 'stop']);
  });

  it('is not offered otherwise, nor on the sign-in flight itself', () => {
    const ids = (f: FlightInfo) =>
      flightActionGroups(f, at)
        .flat()
        .map((a) => a.id);
    expect(ids(flight({ status: 'done' }))).not.toContain('signIn');
    expect(ids(flight({ signIn: true, signedOut: true }))).not.toContain('signIn');
  });
});
