import type { ServerMessage } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outputGate } from './backpressure.js';

function fakeSocket() {
  return {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    sent: [] as ServerMessage[],
    send(data: string) {
      this.sent.push(JSON.parse(data) as ServerMessage);
    },
  };
}

const output = (flightId: string, data = 'x'): ServerMessage => ({
  type: 'output',
  flightId,
  data,
});
const snapshot = (flightId: string): ServerMessage => ({
  type: 'snapshot',
  flightId,
  data: 'all of it',
  cols: 80,
  rows: 24,
});
const options = { cap: 100, resume: 10, pollMs: 50 };

describe('outputGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends everything while the client keeps up', () => {
    const socket = fakeSocket();
    const resync = vi.fn();
    const gate = outputGate(socket, resync, options);
    gate.send(output('a', '1'));
    socket.bufferedAmount = 100;
    gate.send(output('a', '2'));
    expect(socket.sent).toEqual([output('a', '1'), output('a', '2')]);
    vi.advanceTimersByTime(1000);
    expect(resync).not.toHaveBeenCalled();
  });

  it('skips output over the cap, then asks for a snapshot once the socket drains', () => {
    const socket = fakeSocket();
    const gate = outputGate(socket, (id) => gate.send(snapshot(id)), options);
    socket.bufferedAmount = 101;
    gate.send(output('a', 'lost'));
    // Still skipped under the cap: output after a gap would garble the tile.
    socket.bufferedAmount = 50;
    gate.send(output('a', 'lost too'));
    // Another flight on the same socket is not behind, and other messages always go.
    gate.send(output('b', 'kept'));
    gate.send({ type: 'git-changed', flightId: 'a' });
    vi.advanceTimersByTime(50);
    expect(socket.sent).toEqual([output('b', 'kept'), { type: 'git-changed', flightId: 'a' }]);
    socket.bufferedAmount = 10;
    vi.advanceTimersByTime(50);
    gate.send(output('a', 'after'));
    expect(socket.sent.slice(2)).toEqual([snapshot('a'), output('a', 'after')]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('owes no snapshot to a flight the client detached from, or attached to again', () => {
    const socket = fakeSocket();
    const resync = vi.fn();
    const gate = outputGate(socket, resync, options);
    socket.bufferedAmount = 101;
    gate.send(output('a'));
    gate.send(output('b'));
    gate.forget('a');
    // A new attach sends its own snapshot, which goes out even over the cap.
    gate.send(snapshot('b'));
    expect(socket.sent).toEqual([snapshot('b')]);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(50);
    expect(resync).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds only the newest flight list while the client is not reading, and sends it after (#376)', () => {
    const socket = fakeSocket();
    const gate = outputGate(socket, vi.fn(), options);
    const list = (n: number): ServerMessage =>
      ({ type: 'flights', flights: [], ...{ n } }) as never;
    const notes = (id: string, text: string): ServerMessage =>
      ({ type: 'board-notes', constellationId: id, notes: [{ text }] }) as never;
    socket.bufferedAmount = 101;
    for (let n = 1; n <= 500; n++) gate.send(list(n));
    gate.send(notes('m1', 'first'));
    gate.send(notes('m2', 'other mission'));
    gate.send(notes('m1', 'newer'));
    // Small messages still go.
    gate.send({ type: 'git-changed', flightId: 'a' });
    expect(socket.sent).toEqual([{ type: 'git-changed', flightId: 'a' }]);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(50);
    expect(socket.sent.slice(1)).toEqual([
      list(500),
      notes('m1', 'newer'),
      notes('m2', 'other mission'),
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds the newest of each flight, never ahead of a list held before it (#340)', () => {
    const socket = fakeSocket();
    const gate = outputGate(socket, vi.fn(), options);
    const list = (n: number): ServerMessage =>
      ({ type: 'flights', flights: [], ...{ n } }) as never;
    const one = (id: string, n: number): ServerMessage =>
      ({ type: 'flight', flight: { id }, ...{ n } }) as never;
    socket.bufferedAmount = 101;
    gate.send(one('a', 1));
    // A list replaces every flight's own message held before it.
    gate.send(list(1));
    gate.send(one('b', 1));
    gate.send(one('b', 2));
    // The client has caught up part way: a flight's message still waits for the list held.
    socket.bufferedAmount = 50;
    gate.send(one('a', 2));
    expect(socket.sent).toEqual([]);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(50);
    expect(socket.sent).toEqual([list(1), one('b', 2), one('a', 2)]);
    // With nothing held, each goes at once.
    gate.send(one('a', 3));
    expect(socket.sent.at(-1)).toEqual(one('a', 3));
  });

  it('drops a held list that a newer one sent once the client caught up replaces', () => {
    const socket = fakeSocket();
    const gate = outputGate(socket, vi.fn(), options);
    const missions = (n: number): ServerMessage =>
      ({ type: 'missions', missions: [], ...{ n } }) as never;
    socket.bufferedAmount = 101;
    gate.send(missions(1));
    socket.bufferedAmount = 0;
    gate.send(missions(2));
    vi.advanceTimersByTime(50);
    expect(socket.sent).toEqual([missions(2)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('survives a resync that throws, and stops when the socket closes', () => {
    const socket = fakeSocket();
    const resync = vi.fn((id: string) => {
      if (id === 'gone') throw new Error('no flight with id gone');
    });
    const gate = outputGate(socket, resync, options);
    socket.bufferedAmount = 101;
    gate.send(output('gone'));
    gate.send(output('a'));
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(50);
    expect(resync.mock.calls).toEqual([['gone'], ['a']]);

    socket.bufferedAmount = 101;
    gate.send(output('a'));
    socket.readyState = 3;
    gate.send(output('b'));
    gate.dispose();
    vi.advanceTimersByTime(1000);
    expect(resync).toHaveBeenCalledTimes(2);
    expect(socket.sent).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
