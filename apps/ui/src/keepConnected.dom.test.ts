// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DaemonClient, type SocketLike } from './client';
import { type KeptConnection, keepConnected, RECONNECT_DELAYS_MS } from './keepConnected';

let kept: KeptConnection | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  kept?.dispose();
  vi.useRealTimers();
});

function setup() {
  const open = vi.fn();
  let awake = () => {};
  const off = vi.fn();
  kept = keepConnected(open, (listener) => {
    awake = listener;
    return off;
  });
  return { open, off, kept, awake: () => awake() };
}

it('opens a lost connection again by itself, waiting longer each time (#720)', () => {
  const { open, kept } = setup();
  vi.advanceTimersByTime(600_000);
  expect(open).not.toHaveBeenCalled();
  for (const [i, wait] of [...RECONNECT_DELAYS_MS, 30_000].entries()) {
    kept.lost();
    vi.advanceTimersByTime(wait - 1);
    expect(open).toHaveBeenCalledTimes(i);
    vi.advanceTimersByTime(1);
    expect(open).toHaveBeenCalledTimes(i + 1);
  }
  // Connected: nothing more is tried, and the next loss starts from the short wait.
  kept.opened();
  vi.advanceTimersByTime(600_000);
  expect(open).toHaveBeenCalledTimes(6);
  kept.lost();
  vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0] as number);
  expect(open).toHaveBeenCalledTimes(7);
});

it('opens it at once when the PC wakes or the window shows, only while it is lost', () => {
  const { open, off, kept, awake } = setup();
  const show = () => document.dispatchEvent(new Event('visibilitychange'));
  awake();
  show();
  expect(open).not.toHaveBeenCalled();
  kept.lost();
  awake();
  expect(open).toHaveBeenCalledTimes(1);
  kept.lost();
  show();
  expect(open).toHaveBeenCalledTimes(2);
  // The try already made is not made again by the timer.
  vi.advanceTimersByTime(600_000);
  expect(open).toHaveBeenCalledTimes(2);
  kept.lost();
  kept.dispose();
  awake();
  show();
  vi.advanceTimersByTime(600_000);
  expect(open).toHaveBeenCalledTimes(2);
  expect(off).toHaveBeenCalled();
});

it('brings a board back after the PC slept, with its tiles attached again', () => {
  const sockets: (SocketLike & { sent: unknown[] })[] = [];
  const socket = () => {
    const s = {
      readyState: 0,
      sent: [] as unknown[],
      send: (data: string) => void s.sent.push(JSON.parse(data)),
      close: () => {},
      onopen: null,
      onmessage: null,
      onclose: null,
    } as SocketLike & { sent: unknown[] };
    sockets.push(s);
    return s;
  };
  const up = (s: SocketLike) => {
    s.readyState = 1;
    s.onopen?.(new Event('open'));
  };
  const client: DaemonClient = new DaemonClient(
    socket(),
    () => {},
    undefined,
    () => kept?.lost(),
    undefined,
    undefined,
    { onOpened: () => kept?.opened() },
  );
  kept = keepConnected(
    () => client.reopen(socket()),
    () => () => {},
  );
  up(sockets[0] as SocketLike);
  client.attach('a', 80, 24, () => {});
  // The PC goes to sleep: Chromium closes the socket.
  (sockets[0] as SocketLike).readyState = 3;
  sockets[0]?.onclose?.(new Event('close') as CloseEvent);
  expect(client.input('a', 'x')).toBe(false);
  vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0] as number);
  expect(sockets).toHaveLength(2);
  up(sockets[1] as SocketLike);
  expect(sockets[1]?.sent).toEqual([
    { type: 'subscribe-flights' },
    { type: 'resize', flightId: 'a', cols: 80, rows: 24 },
    { type: 'attach', flightId: 'a' },
  ]);
  expect(client.input('a', 'x')).toBe(true);
  // A late close of the old socket is not a loss of the new one.
  sockets[0]?.onclose?.(new Event('close') as CloseEvent);
  vi.advanceTimersByTime(600_000);
  expect(sockets).toHaveLength(2);
});
