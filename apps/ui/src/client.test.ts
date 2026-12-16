import type { ClientMessage, FlightInfo, PageError, ServerMessage } from '@fd/shared';
import { ClientMessage as ClientSchema, INPUT_MAX } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonClient, inputChunks, type SocketLike, type TileMessage } from './client';
import { DROPPED_LIST_ERROR, withDaemonError } from './daemonError';
import { resetPageErrors, setPageErrorSender } from './pageErrors';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: ClientMessage[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  receive(msg: ServerMessage) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(msg) }));
  }
}

function setup() {
  const socket = new FakeSocket();
  const lists: FlightInfo[][] = [];
  const client = new DaemonClient(socket, (flights) => lists.push(flights));
  return { socket, client, lists };
}

afterEach(() => {
  vi.useRealTimers();
  resetPageErrors();
});

describe('DaemonClient', () => {
  it('subscribes and replays attachments made before the socket opened', () => {
    const { socket, client } = setup();
    client.attach('a', 80, 24, () => {});
    expect(socket.sent).toEqual([]);
    socket.open();
    expect(socket.sent).toEqual([
      { type: 'subscribe-flights' },
      { type: 'resize', flightId: 'a', cols: 80, rows: 24 },
      { type: 'attach', flightId: 'a' },
    ]);
  });

  it('says input was not sent while the socket is not open, and never sends it later (#572)', () => {
    const { socket, client } = setup();
    expect(client.input('a', 'x')).toBe(false);
    socket.open();
    expect(socket.sent).not.toContainEqual(expect.objectContaining({ type: 'input' }));
    expect(client.input('a', 'y')).toBe(true);
    expect(socket.sent).toContainEqual({ type: 'input', flightId: 'a', data: 'y' });
    socket.close();
    expect(client.input('a', 'z')).toBe(false);
  });

  it('routes tile messages by flight and flight lists to the callback', () => {
    const { socket, client, lists } = setup();
    socket.open();
    const a: TileMessage[] = [];
    const b: TileMessage[] = [];
    client.attach('a', 80, 24, (m) => a.push(m));
    client.attach('b', 80, 24, (m) => b.push(m));

    socket.receive({ type: 'output', flightId: 'b', data: 'hi' });
    socket.receive({ type: 'exited', flightId: 'a', exit: { exitCode: 0 } });
    const flights = [
      {
        id: 'a',
        cwd: 'C:\\x',
        args: [],
        pid: 1,
        exit: null,
        status: 'idle' as const,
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
      },
    ];
    socket.receive({ type: 'flights', flights });

    expect(a).toEqual([{ type: 'exited', flightId: 'a', exit: { exitCode: 0 } }]);
    expect(b).toEqual([{ type: 'output', flightId: 'b', data: 'hi' }]);
    expect(lists).toEqual([flights]);
  });

  it('puts one changed flight in place in the list it last had, keeping the others (#340)', () => {
    const { socket, lists } = setup();
    socket.open();
    const flight = (id: string, name: string | null = null): FlightInfo => ({
      id,
      cwd: 'C:\\x',
      args: [],
      pid: 1,
      exit: null,
      status: 'idle',
      statusSince: 0,
      sessionId: null,
      hasConversation: false,
      muted: false,
      notice: null,
      name,
      color: '#4e94ce',
      worktree: null,
      stopped: false,
      crashSeen: false,
      hooksMissing: false,
      promptPending: false,
    });
    // Before any list, and for a flight the list does not have, there is nothing to change.
    socket.receive({ type: 'flight', flight: flight('a', 'early') });
    socket.receive({ type: 'flights', flights: [flight('a'), flight('b')] });
    socket.receive({ type: 'flight', flight: flight('c', 'unknown') });
    expect(lists).toHaveLength(1);
    socket.receive({ type: 'flight', flight: flight('b', 'api') });
    expect(lists).toHaveLength(2);
    expect(lists[1]?.map((f) => f.name)).toEqual([null, 'api']);
    // The flight that did not change is the same object, so nothing showing it renders again.
    expect(lists[1]?.[0]).toBe(lists[0]?.[0]);
    socket.receive({ type: 'flight', flight: flight('a', 'web') });
    expect(lists[2]?.map((f) => f.name)).toEqual(['web', 'api']);
  });

  it('detaches, and a stale detach does not drop a newer handler for the same flight', () => {
    const { socket, client } = setup();
    socket.open();
    const first = client.attach('a', 80, 24, () => {});
    const got: TileMessage[] = [];
    client.attach('a', 100, 30, (m) => got.push(m));
    first();
    socket.receive({ type: 'output', flightId: 'a', data: 'x' });
    expect(got).toHaveLength(1);
    expect(socket.sent.filter((m) => m.type === 'detach')).toEqual([]);
  });

  it('sends detach when the current handler goes away', () => {
    const { socket, client } = setup();
    socket.open();
    const detach = client.attach('a', 80, 24, () => {});
    detach();
    expect(socket.sent.at(-1)).toEqual({ type: 'detach', flightId: 'a' });
  });

  it('reports when the connection to the daemon ends', () => {
    const socket = new FakeSocket();
    let closed = 0;
    new DaemonClient(
      socket,
      () => {},
      () => {},
      () => closed++,
    );
    socket.open();
    socket.onclose?.({} as CloseEvent);
    expect(closed).toBe(1);
  });

  it('passes an error message from the daemon to the callback, saying whether it is stray', () => {
    const socket = new FakeSocket();
    const seen: [string, boolean][] = [];
    new DaemonClient(socket, () => {}, undefined, undefined, undefined, undefined, {
      onError: (message, stray) => seen.push([message, stray]),
    });
    socket.open();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    socket.onmessage?.({
      data: JSON.stringify({ type: 'error', message: 'invalid message' }),
    } as MessageEvent);
    socket.onmessage?.({
      data: JSON.stringify({ type: 'error', message: 'boom', stray: true }),
    } as MessageEvent);
    expect(seen).toEqual([
      ['invalid message', false],
      ['boom', true],
    ]);
    expect(logged).toHaveBeenCalledWith('daemon:', 'invalid message');
    logged.mockRestore();
  });

  it('raises the daemon error notice once when it drops a flight list it cannot read', async () => {
    const socket = new FakeSocket();
    const seen: string[] = [];
    const lists: FlightInfo[][] = [];
    new DaemonClient(socket, (f) => lists.push(f), undefined, undefined, undefined, undefined, {
      onError: (message) => seen.push(message),
    });
    socket.open();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad = { data: JSON.stringify({ type: 'flights', flights: [{ id: 'a', exit: {} }] }) };
    socket.onmessage?.(bad as MessageEvent);
    socket.onmessage?.(bad as MessageEvent);
    // Another dropped message, or one that is not JSON, is no reason for the notice.
    socket.onmessage?.({ data: JSON.stringify({ type: 'output', flightId: 'a' }) } as MessageEvent);
    socket.onmessage?.({ data: 'not json' } as MessageEvent);
    expect(lists).toEqual([]);
    expect(seen).toEqual([DROPPED_LIST_ERROR]);
    // Every dropped message reaches daemon.log by its type, never what it carried (#592).
    const reported: PageError[] = [];
    setPageErrorSender(async (errors) => void reported.push(...errors));
    await vi.waitFor(() => expect(reported).toHaveLength(3));
    expect(reported.map((e) => [e.kind, e.message])).toEqual([
      ['schema', 'a "flights" message from the daemon did not pass the schema'],
      ['schema', 'a "output" message from the daemon did not pass the schema'],
      ['schema', 'a message from the daemon did not pass the schema'],
    ]);
    setPageErrorSender(null);
    expect(withDaemonError(null, DROPPED_LIST_ERROR, true)).toEqual({
      reason:
        'it sent a flight list the board could not read, so the flights shown may be out of date',
      count: 1,
    });

    // A list that can be read ends it, so a later dropped one is told again.
    socket.receive({ type: 'flights', flights: [] });
    socket.onmessage?.(bad as MessageEvent);
    expect(lists).toEqual([[]]);
    expect(seen).toEqual([DROPPED_LIST_ERROR, DROPPED_LIST_ERROR]);
    logged.mockRestore();
  });

  it('raises the same notice when it drops one flight it cannot read', () => {
    const socket = new FakeSocket();
    const seen: string[] = [];
    new DaemonClient(socket, () => {}, undefined, undefined, undefined, undefined, {
      onError: (message) => seen.push(message),
    });
    socket.open();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad = { data: JSON.stringify({ type: 'flight', flight: { id: 'a', exit: {} } }) };
    socket.onmessage?.(bad as MessageEvent);
    expect(seen).toEqual([DROPPED_LIST_ERROR]);
    logged.mockRestore();
  });

  it('passes saved settings to the callback', () => {
    const socket = new FakeSocket();
    const seen: unknown[] = [];
    new DaemonClient(
      socket,
      () => {},
      () => {},
      () => {},
      (settings) => seen.push(settings),
      (unsaved) => seen.push(unsaved),
    );
    socket.open();
    socket.receive({ type: 'settings', settings: { terminalFontSize: 16 } });
    expect(seen).toEqual([{ terminalFontSize: 16 }]);
    socket.receive({ type: 'resume-unsaved', unsaved: true });
    socket.receive({ type: 'resume-unsaved', unsaved: false });
    expect(seen.slice(1)).toEqual([true, false]);
  });

  it('sends a paste over the input limit as valid messages, in order', () => {
    const { socket, client } = setup();
    socket.open();
    const paste = 'abcdefghij'.repeat(20_000);
    client.input('a', paste);
    const inputs = socket.sent.filter((m) => m.type === 'input');
    expect(inputs).toHaveLength(Math.ceil(paste.length / INPUT_MAX));
    for (const m of inputs) expect(ClientSchema.safeParse(m).success).toBe(true);
    expect(inputs.map((m) => m.data).join('')).toBe(paste);
  });

  it('drops input and resize while the socket is not open', () => {
    vi.useFakeTimers();
    const { socket, client } = setup();
    client.input('a', 'x');
    client.resize('a', 80, 24);
    vi.runAllTimers();
    expect(socket.sent).toEqual([]);
  });

  it('sends only the final size of a burst of resizes, per flight', () => {
    vi.useFakeTimers();
    const { socket, client } = setup();
    socket.open();
    socket.sent = [];
    for (let cols = 200; cols >= 100; cols -= 10) {
      client.resize('a', cols, 40);
      client.resize('b', cols, 30);
      vi.advanceTimersByTime(16);
    }
    expect(socket.sent).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(socket.sent).toEqual([
      { type: 'resize', flightId: 'a', cols: 100, rows: 40 },
      { type: 'resize', flightId: 'b', cols: 100, rows: 30 },
    ]);
  });

  it('never sends a size from a tile that has detached, nor after the next tile attached', () => {
    vi.useFakeTimers();
    const { socket, client } = setup();
    socket.open();
    const detach = client.attach('a', 80, 24, () => {});
    // The tile is resized, then removed before the size was sent (a layout change, a pop-out).
    client.resize('a', 40, 10);
    detach();
    socket.sent = [];
    vi.advanceTimersByTime(200);
    expect(socket.sent).toEqual([]);

    // Resized, then replaced by a new tile at another size: only the new tile's size counts.
    client.attach('b', 80, 24, () => {});
    client.resize('b', 40, 10);
    client.attach('b', 120, 30, () => {});
    socket.sent = [];
    vi.advanceTimersByTime(200);
    expect(socket.sent).toEqual([]);
  });
});

describe('permission cards of flights in no mission (#193)', () => {
  it('hands each pushed list to the board, and drops one that is not cards', () => {
    const socket = new FakeSocket();
    const pushed: unknown[] = [];
    new DaemonClient(socket, () => {}, undefined, undefined, undefined, undefined, {
      onPermissions: (permissions) => pushed.push(permissions),
    });
    const card = {
      id: 'card-1',
      flightId: 'a',
      member: 'billing',
      tool: 'Bash',
      summary: 'npm install',
      askedAt: 1,
    };
    socket.receive({ type: 'permissions', permissions: [card] });
    socket.receive({ type: 'permissions', permissions: [] });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    socket.receive({ type: 'permissions', permissions: [{ id: 'x' }] } as unknown as ServerMessage);
    logged.mockRestore();
    expect(pushed).toEqual([[card], []]);
  });
});

describe('inputChunks', () => {
  it('keeps short input whole', () => {
    expect(inputChunks('hello', 4096)).toEqual(['hello']);
    expect(inputChunks('', 4)).toEqual(['']);
  });

  it('never splits a surrogate pair', () => {
    const chunks = inputChunks('abc\u{1F600}def', 4);
    expect(chunks).toEqual(['abc', '\u{1F600}de', 'f']);
    expect(chunks.join('')).toBe('abc\u{1F600}def');
  });
});
