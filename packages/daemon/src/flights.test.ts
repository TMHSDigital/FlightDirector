import os from 'node:os';
import path from 'node:path';
import {
  FLIGHT_COLORS,
  type FlightInfo,
  FlightInfo as FlightInfoSchema,
  HookPayload,
  type ServerMessage,
  ServerMessage as ServerMessageSchema,
  TILE_SCROLLBACK,
} from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  assignChanged,
  DRAFT_MS,
  excerpt,
  FlightError,
  FlightRegistry,
  HOOKS_MISSING_MS,
  hasPrintable,
  PROMPT_ENTER_DELAY_MS,
  PROMPT_IN_FLIGHT_MS,
  type PtyLike,
  promptPaste,
  readable,
  SEARCH_PER_FLIGHT,
  SUMMARY_LENGTH,
  type Subscriber,
  summarize,
} from './flights.js';
import { restartOptions, resumableRecords } from './resume.js';
import { trace } from './trace.js';

class FakePty implements PtyLike {
  pid = 1234;
  writes: string[] = [];
  sizes: [number, number][] = [];
  killed = false;
  #data: ((d: string) => void)[] = [];
  #exit: ((e: { exitCode: number; signal?: number }) => void)[] = [];

  onData = (fn: (d: string) => void) => {
    this.#data.push(fn);
    return { dispose: () => {} };
  };
  onExit = (fn: (e: { exitCode: number; signal?: number }) => void) => {
    this.#exit.push(fn);
    return { dispose: () => {} };
  };
  write(d: string) {
    this.writes.push(d);
  }
  resize(c: number, r: number) {
    this.sizes.push([c, r]);
  }
  kill() {
    this.killed = true;
  }
  emitData(d: string) {
    for (const fn of this.#data) fn(d);
  }
  /** No code is what node-pty on Windows gives when the socket closes before the exit is known. */
  emitExit(exitCode?: number) {
    for (const fn of this.#exit) fn({ exitCode: exitCode as number });
  }
}

function setup() {
  const clock = { now: 1000 };
  const ptys: FakePty[] = [];
  const spawned: { cwd: string; args: string[] }[] = [];
  const registry = new FlightRegistry(
    ({ cwd, args }) => {
      spawned.push({ cwd, args });
      const p = new FakePty();
      ptys.push(p);
      return p;
    },
    {
      isDirectory: () => true,
      now: () => clock.now,
      noSessionStart: false,
      // The list goes out at once here, so each test can count what was pushed when.
      soon: (fn) => fn(),
    },
  );
  return { registry, ptys, spawned, clock };
}

function collector(): Subscriber & { msgs: ServerMessage[] } {
  const msgs: ServerMessage[] = [];
  return { msgs, send: (m) => msgs.push(m) };
}

/** The flight list as a board has it after these messages: a `flight` replaces its entry. */
function boardView(msgs: ServerMessage[]): FlightInfo[] {
  let list: FlightInfo[] = [];
  for (const msg of msgs) {
    if (msg.type === 'flights') list = msg.flights;
    else if (msg.type === 'flight') {
      list = list.map((f) => (f.id === msg.flight.id ? msg.flight : f));
    }
  }
  return list;
}

// Headless xterm parses writes asynchronously; give its queue time to drain.

// Absolute on every platform (with a drive letter on Windows), and contains spaces.
const CWD = path.join(os.tmpdir(), 'Jane Doe', 'My Repo');

describe('FlightRegistry', () => {
  it('spawns with the given cwd and args and lists the flight', () => {
    const { registry, spawned } = setup();
    const info = registry.create(CWD, { args: ['--permission-mode', 'auto'] });
    expect(spawned).toEqual([{ cwd: CWD, args: ['--permission-mode', 'auto'] }]);
    expect(info).toMatchObject({ cwd: CWD, pid: 1234, exit: null });
    expect(registry.list()).toEqual([info]);
  });

  it('adds Remote Control itself, before --resume, and never for the sign-in flight (#637)', () => {
    const spawned: { args: string[] }[] = [];
    const asked: { role?: string | undefined; label: string }[] = [];
    const registry = new FlightRegistry(
      ({ args }) => {
        spawned.push({ args });
        return new FakePty();
      },
      {
        isDirectory: () => true,
        soon: (fn) => fn(),
        remoteFor: (f) => {
          asked.push(f);
          return f.role === 'assistant' ? 'FlightDirector Assistant (PC)' : null;
        },
      },
    );
    const a = registry.create(CWD, {
      role: 'assistant',
      name: 'Assistant',
      resumeSessionId: '0b7a0f2e-5d1e-4f43-9b8e-3b5f1c2d4e6a',
      args: ['--model', 'opus'],
    });
    expect(spawned[0]?.args).toEqual([
      '--remote-control',
      'FlightDirector Assistant (PC)',
      '--resume',
      '0b7a0f2e-5d1e-4f43-9b8e-3b5f1c2d4e6a',
      '--model',
      'opus',
    ]);
    expect(a.remote).toBe('FlightDirector Assistant (PC)');
    // Its own args keep only what the caller gave, so a resume does not pass it twice.
    expect(a.args).toEqual(['--model', 'opus']);
    const plain = registry.create(CWD);
    expect(plain.remote).toBeUndefined();
    expect(spawned[1]?.args).toEqual([]);
    expect(asked.at(-1)).toEqual({ role: undefined, label: 'My Repo' });
    registry.create(CWD, { signIn: true });
    expect(asked).toHaveLength(2);
  });

  it('finds one flight by id, as a copy, and undefined for an unknown id', () => {
    const { registry } = setup();
    const info = registry.create(CWD);
    const found = registry.find(info.id);
    expect(found).toEqual(info);
    if (found) found.name = 'changed';
    expect(registry.find(info.id)?.name).toBe(info.name);
    expect(registry.find('nope')).toBeUndefined();
  });

  it("keeps the Assistant's whole last reply, and only the Assistant's", () => {
    const { registry } = setup();
    const helper = registry.create(CWD, { role: 'assistant', name: 'Assistant' });
    const other = registry.create(CWD);
    const message = `Two flights need you.\n\n- api waits on a permission.\n- web finished.\n${'x'.repeat(9000)}`;
    for (const { id } of [helper, other]) {
      registry.hook(id, { hook_event_name: 'Stop', last_assistant_message: message });
    }
    expect(registry.info(helper.id).summary).toBe('Two flights need you.');
    expect(registry.info(helper.id).reply).toHaveLength(8000);
    expect(registry.info(helper.id).reply?.startsWith('Two flights need you.\n\n- api')).toBe(true);
    expect(registry.info(other.id).reply).toBeUndefined();
    // A new prompt clears it, as it clears the summary.
    registry.hook(helper.id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(helper.id).reply).toBeUndefined();
  });

  it('gives the last lines of a flight that have text, oldest first', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    ptys[0]?.emitData('one\r\n\r\ntwo\r\nthree\r\n\r\n');
    await vi.waitFor(() => expect(registry.tail(id, 10)).toEqual(['one', 'two', 'three']));
    expect(registry.tail(id, 2)).toEqual(['two', 'three']);
    expect(() => registry.tail('nope', 2)).toThrow(FlightError);
  });

  it('refuses claude flags outside the allowlist on every start, including resume', () => {
    const { registry, spawned } = setup();
    const sid = 'deadbeef-0000-4000-8000-000000000001';
    expect(() => registry.create(CWD, { args: ['--mcp-config', 'C:\\evil.json'] })).toThrow(
      /not allowed/,
    );
    expect(() =>
      registry.create(CWD, { args: ['--settings', 'C:\\x.json'], resumeSessionId: sid }),
    ).toThrow(/not allowed/);
    expect(spawned).toEqual([]);
  });

  it('rejects relative or missing directories', async () => {
    const { registry } = setup();
    expect(() => registry.create('relative\\dir')).toThrow(FlightError);
    await expect(registry.requireFolder(CWD)).resolves.toBeUndefined();
    const missing = new FlightRegistry(() => new FakePty(), { isDirectory: () => false });
    await expect(missing.requireFolder(CWD)).rejects.toThrow(/cwd is not a directory/);
    expect(await missing.isDirectory(CWD)).toBe(false);
  });

  it('sends a snapshot of earlier output on attach, then streams live output', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    // Output is broadcast once the mirror has parsed it, so a probe shows when that happened.
    const probe = collector();
    registry.attach(id, probe);
    ptys[0]?.emitData('hello ');
    await vi.waitFor(() => expect(probe.msgs).toHaveLength(2));
    registry.detach(id, probe);

    const sub = collector();
    registry.attach(id, sub);
    ptys[0]?.emitData('world');
    await vi.waitFor(() =>
      expect(sub.msgs.slice(1)).toEqual([{ type: 'output', flightId: id, data: 'world' }]),
    );

    expect(sub.msgs[0]).toMatchObject({ type: 'snapshot', cols: 120, rows: 30 });
    expect(sub.msgs[0]?.type === 'snapshot' && sub.msgs[0].data).toContain('hello');
  });

  // The snapshot sends the whole mirror, so this also pins the mirror to TILE_SCROLLBACK lines.
  it('keeps and sends no more scrollback than a tile keeps', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const probe = collector();
    registry.attach(id, probe);
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${String(i).padStart(4, '0')}`);
    ptys[0]?.emitData(lines.join('\r\n'));
    await vi.waitFor(() => expect(probe.msgs).toHaveLength(2));
    const sub = collector();
    registry.attach(id, sub);
    const data = sub.msgs[0]?.type === 'snapshot' ? sub.msgs[0].data : '';
    expect(data).toContain('line 1999');
    expect(data).toContain(`line ${String(1999 - TILE_SCROLLBACK).padStart(4, '0')}`);
    expect(data).not.toContain('line 0100');
  });

  it('finds text in every flight, newest first, capped per flight (#331)', async () => {
    const { registry, ptys } = setup();
    const a = registry.create(CWD);
    const b = registry.create(CWD);
    const many = Array.from({ length: 8 }, (_, i) => `step ${i}: TypeError in cart.ts`);
    ptys[0]?.emitData(`${many.join('\r\n')}\r\nall good\r\n`);
    ptys[1]?.emitData('Build ok\r\nnothing to see\r\n');
    await vi.waitFor(async () => expect(await registry.search('nothing to')).toHaveLength(1));
    const hits = await registry.search('typeerror');
    expect(hits).toHaveLength(SEARCH_PER_FLIGHT);
    expect(hits.every((h) => h.flightId === a.id)).toBe(true);
    expect(hits[0]?.text).toBe('step 7: TypeError in cart.ts');
    expect(await registry.search('build OK')).toEqual([
      { flightId: b.id, line: expect.any(Number), text: 'Build ok' },
    ]);
    expect(await registry.search('not there')).toEqual([]);
  });

  it('gives the event loop a turn between flights while it searches (#351)', async () => {
    const { registry } = setup();
    for (let i = 0; i < 3; i++) registry.create(CWD);
    const order: string[] = [];
    const searching = registry.search('nothing here').then(() => order.push('search done'));
    setImmediate(() => order.push('other work'));
    await searching;
    expect(order).toEqual(['other work', 'search done']);
  });

  it('cuts a long line around the match', () => {
    const line = `${'a'.repeat(300)}NEEDLE${'b'.repeat(300)}`;
    const cut = excerpt(line, 300, 6);
    expect(cut).toContain('NEEDLE');
    expect(cut.startsWith('...') && cut.endsWith('...')).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(166);
    expect(excerpt('short line', 0, 5)).toBe('short line');
  });

  it('knows when the user is writing a prompt that is not sent yet', () => {
    const { registry, clock } = setup();
    const { id } = registry.create(CWD);
    expect(registry.hasDraft(id)).toBe(false);
    // Arrow keys and focus reports are not text.
    registry.input(id, '\x1b[A');
    registry.input(id, '\x1b[I');
    expect(registry.hasDraft(id)).toBe(false);
    registry.input(id, 'fix the');
    expect(registry.hasDraft(id)).toBe(true);
    registry.input(id, '\r');
    expect(registry.hasDraft(id)).toBe(false);
    registry.input(id, 'never mind');
    registry.input(id, '\x03');
    expect(registry.hasDraft(id)).toBe(false);
    // A draft left alone stops counting, so notes are not held for ever.
    registry.input(id, 'half a thought');
    clock.now += DRAFT_MS + 1;
    expect(registry.hasDraft(id)).toBe(false);
    expect(registry.hasDraft('nope')).toBe(false);
    expect(hasPrintable('\x1b[200~pasted\x1b[201~')).toBe(true);
    expect(hasPrintable('\x1b[1;5C\x7f\t')).toBe(false);
    // The terminal's own answers (a colour, the device) are not typing either.
    expect(hasPrintable('\x1b]11;rgb:0d0d/1111/1717\x07')).toBe(false);
    expect(hasPrintable('\x1b]10;rgb:ffff/ffff/ffff\x1b\\\x1b[?1;2c')).toBe(false);
    expect(hasPrintable('\x1bP1$r0m\x1b\\')).toBe(false);
    expect(hasPrintable('\x1bb')).toBe(false);
    expect(hasPrintable('\x1b]11;rgb:0d0d/1111/1717\x07x')).toBe(true);
  });

  it('sends the board a flight list it can read, whatever one flight holds', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    const good = registry.list();
    expect(readable(good)).toEqual(good);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // More edited files than the schema allows would make the board drop the whole list.
    const bad = [{ ...good[0], id, touched: Array(100_000).fill('a.ts') }] as typeof good;
    const sent = readable(bad);
    expect(sent[0]).not.toHaveProperty('touched');
    expect(sent[0]?.id).toBe(id);
    expect(errors).toHaveBeenCalledWith(
      expect.stringMatching(/did not pass the board schema/),
      expect.stringMatching(/touched/),
    );
    errors.mockRestore();
  });

  it('writes input and resizes both the pty and the mirror', () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    registry.input(id, 'hi\r');
    registry.resize(id, 100, 40);
    expect(ptys[0]?.writes).toEqual(['hi\r']);
    expect(ptys[0]?.sizes).toEqual([[100, 40]]);
    const sub = collector();
    registry.attach(id, sub);
    expect(sub.msgs[0]).toMatchObject({ cols: 100, rows: 40 });
  });

  it('never lets a phone set the size of a terminal a tile at the PC shows', () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const pc = collector();
    const phone = Object.assign(collector(), { viewer: true });
    const sizes = () => phone.msgs.filter((m) => m.type === 'size');
    // The PC's tile shows the flight at its size.
    registry.resize(id, 160, 50, pc);
    registry.attach(id, pc);
    // A phone opens the same flight: its own size changes nothing, and it is told to follow.
    registry.resize(id, 44, 30, phone);
    registry.attach(id, phone);
    expect(ptys[0]?.sizes).toEqual([[160, 50]]);
    expect(sizes().at(-1)).toMatchObject({ cols: 160, rows: 50, follow: true });
    expect(phone.msgs.find((m) => m.type === 'snapshot')).toMatchObject({ cols: 160, rows: 50 });
    // The PC's tile is resized: the phone hears of it, and the PC is sent no size message.
    registry.resize(id, 120, 40, pc);
    expect(ptys[0]?.sizes).toEqual([
      [160, 50],
      [120, 40],
    ]);
    expect(sizes().at(-1)).toMatchObject({ cols: 120, rows: 40, follow: true });
    expect(pc.msgs.some((m) => m.type === 'size')).toBe(false);
    // The PC's tile lets go (another tab, the tray): now the phone's size is the terminal's.
    registry.detach(id, pc);
    expect(ptys[0]?.sizes.at(-1)).toEqual([44, 30]);
    expect(sizes().at(-1)).toMatchObject({ cols: 44, rows: 30, follow: false });
    // And back: the PC's size again, whatever the phone asks meanwhile.
    registry.resize(id, 160, 50, pc);
    registry.resize(id, 40, 20, phone);
    expect(ptys[0]?.sizes.at(-1)).toEqual([160, 50]);
    expect(sizes().at(-1)).toMatchObject({ cols: 160, rows: 50, follow: true });
    // A connection that drops takes its size with it.
    registry.detachAll(pc);
    expect(ptys[0]?.sizes.at(-1)).toEqual([40, 20]);
    registry.detachAll(phone);
    expect(ptys[0]?.sizes.at(-1)).toEqual([40, 20]);
  });

  it('never gives a terminal the few columns a phone measures before its screen is laid out', () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const phone = Object.assign(collector(), { viewer: true });
    registry.resize(id, 11, 4, phone);
    registry.attach(id, phone);
    expect(ptys[0]?.sizes).toEqual([]);
    expect(phone.msgs.some((m) => m.type === 'size')).toBe(false);
    registry.resize(id, 47, 43, phone);
    expect(ptys[0]?.sizes).toEqual([[47, 43]]);
    expect(phone.msgs.at(-1)).toMatchObject({ type: 'size', cols: 47, rows: 43, follow: false });
  });

  it('gives the terminal the size the last tile at the PC asked for', () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const board = collector();
    const popOut = collector();
    registry.resize(id, 100, 30, board);
    registry.resize(id, 140, 45, popOut);
    registry.resize(id, 100, 30, board);
    expect(ptys[0]?.sizes).toEqual([
      [100, 30],
      [140, 45],
      [100, 30],
    ]);
    // The same size again reaches the terminal once.
    registry.resize(id, 100, 30, board);
    expect(ptys[0]?.sizes).toHaveLength(3);
  });

  it('broadcasts exit, ignores later input, and tells late attachers', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const sub = collector();
    registry.attach(id, sub);
    ptys[0]?.emitExit(2);
    await vi.waitFor(() =>
      expect(sub.msgs.at(-1)).toEqual({ type: 'exited', flightId: id, exit: { exitCode: 2 } }),
    );

    registry.input(id, 'x');
    expect(ptys[0]?.writes).toEqual([]);

    const late = collector();
    registry.attach(id, late);
    expect(late.msgs.map((m) => m.type)).toEqual(['snapshot', 'exited']);
    expect(registry.list()[0]?.exit).toEqual({ exitCode: 2 });
  });

  it('gives a flight that exits with no exit code one the board can read', async () => {
    const { registry, ptys } = setup();
    const stopped = registry.create(CWD);
    const crashed = registry.create(CWD);
    const list = collector();
    registry.subscribeFlights(list);
    const tile = collector();
    registry.attach(stopped.id, tile);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    registry.stop(stopped.id);
    ptys[0]?.emitExit(undefined);
    ptys[1]?.emitExit(undefined);
    await vi.waitFor(() => expect(registry.list().every((f) => f.exit)).toBe(true));

    // Stopped by FlightDirector: a clean exit. Gone on its own with no code: a crash.
    expect(registry.list().map((f) => [f.exit, f.status])).toEqual([
      [{ exitCode: 0 }, 'exited'],
      [{ exitCode: 1 }, 'error'],
    ]);
    // Only the crash is kept in daemon.log, with its flight, folder, and code (#462).
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringMatching(
        new RegExp(`^daemon: flight ${crashed.id} in .+ exited with code 1 after \\d+s$`),
      ),
    ]);
    warn.mockRestore();
    expect(tile.msgs.at(-1)).toEqual({
      type: 'exited',
      flightId: stopped.id,
      exit: { exitCode: 0 },
    });
    // What the board gets passes its schema, after the trip over the socket as JSON.
    const sent = list.msgs.map((m) => JSON.parse(JSON.stringify(m)));
    for (const m of sent) expect(ServerMessageSchema.safeParse(m).success).toBe(true);
    expect(boardView(sent).map((f) => [f.id, f.exit])).toEqual([
      [stopped.id, { exitCode: 0 }],
      [crashed.id, { exitCode: 1 }],
    ]);
  });

  it('has the process id once node-pty knows it', () => {
    const { registry, ptys } = setup();
    const pty = new FakePty();
    pty.pid = 0;
    const late = new FlightRegistry(() => pty, { isDirectory: () => true, soon: (fn) => fn() });
    // The detailed log has it once, and never a 0 (#784).
    const logged: [string, unknown][] = [];
    const info = vi.spyOn(trace, 'info').mockImplementation((_c, e, _ids, data) => {
      const d = (typeof data === 'function' ? data() : data) as { pid?: number } | undefined;
      logged.push([e, d?.pid]);
    });
    late.create(CWD);
    expect(late.list()[0]?.pid).toBe(0);
    pty.pid = 4321;
    pty.emitData('x');
    pty.emitData('y');
    expect(late.list()[0]?.pid).toBe(4321);
    registry.create(CWD);
    ptys[0]?.emitData('x');
    expect(logged.filter(([e]) => e === 'started' || e === 'process')).toEqual([
      ['started', undefined],
      ['process', 4321],
      ['started', 1234],
    ]);
    info.mockRestore();
    expect(registry.list()[0]?.pid).toBe(1234);
  });

  it('keeps flights that Windows ends at sign-out for Resume, and no crash (#713)', async () => {
    const { registry, ptys, clock } = setup();
    const session = (n: number) => `deadbeef-0000-4000-8000-00000000000${n}`;
    const start = (n: number) => registry.create(CWD, { resumeSessionId: session(n) });
    const exited = (n: number) =>
      vi.waitFor(() => expect(registry.list().filter((f) => f.exit)).toHaveLength(n));
    const idle = start(1);
    const busy = start(2);
    const crashed = start(3);
    registry.hook(idle.id, { hook_event_name: 'SessionStart', session_id: session(1) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // DBG_TERMINATE_PROCESS, as five flights ended when the PC was restarted.
    ptys[0]?.emitExit(0x40010004);
    ptys[1]?.emitExit(0x40010004);
    ptys[2]?.emitExit(1);
    await exited(3);
    expect(registry.list().map((f) => f.status)).toEqual(['exited', 'exited', 'error']);
    const kept = () => resumableRecords(registry.list(), 1).map((r) => [r.id, r.busy]);
    expect(kept()).toEqual([
      [idle.id, undefined],
      [busy.id, true],
    ]);
    registry.remove(idle.id);
    registry.remove(busy.id);
    registry.remove(crashed.id);

    // Announced by Windows, any code counts (node-pty can miss it), until that is long over.
    registry.windowsEnding();
    const announced = start(4);
    ptys[3]?.emitExit(undefined);
    await exited(1);
    clock.now += 10 * 60_000;
    start(5);
    ptys[4]?.emitExit(undefined);
    await exited(2);
    expect(kept()).toEqual([[announced.id, true]]);
    warn.mockRestore();
  });

  it('repairs a bad exit, or leaves one flight out, so the rest of the list arrives', () => {
    const { registry } = setup();
    registry.create(CWD, { name: 'api' });
    registry.create(CWD);
    const [first, second] = registry.list();
    if (!first || !second) throw new Error('two flights expected');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // A required field at fault that can be repaired: an exit with no code.
    const noCode = { ...first, exit: {}, stopped: true } as unknown as typeof first;
    expect(readable([noCode, second])).toEqual([{ ...noCode, exit: { exitCode: 0 } }, second]);
    expect(errors).toHaveBeenLastCalledWith(
      expect.stringMatching(/sent with its exit code repaired/),
      expect.stringMatching(new RegExp(`^api \\(${first.id}\\): exit\\.exitCode`)),
    );

    // One that cannot: the flight is left out, and the other still arrives.
    const noPid = { ...first, pid: 'none' } as unknown as typeof first;
    const sent = readable([noPid, second]);
    expect(sent).toEqual([second]);
    expect(ServerMessageSchema.safeParse({ type: 'flights', flights: sent }).success).toBe(true);
    expect(errors).toHaveBeenLastCalledWith(
      expect.stringMatching(/left out of the list/),
      expect.stringMatching(new RegExp(`^api \\(${first.id}\\): pid`)),
    );
    errors.mockRestore();
  });

  it('stops sending after detach', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const sub = collector();
    const other = collector();
    registry.attach(id, sub);
    registry.attach(id, other);
    registry.detachAll(sub);
    ptys[0]?.emitData('x');
    // Once a subscriber still attached has the output, the detached one would have it too.
    await vi.waitFor(() => expect(other.msgs.map((m) => m.type)).toEqual(['snapshot', 'output']));
    expect(sub.msgs.map((m) => m.type)).toEqual(['snapshot']);
  });

  it('pushes the whole list on subscribe and on create, and the one flight on exit', async () => {
    const { registry, ptys } = setup();
    const a = registry.create(CWD);
    const sub = collector();
    registry.subscribeFlights(sub);
    expect(sub.msgs).toEqual([{ type: 'flights', flights: [a] }]);

    const b = registry.create(CWD);
    expect(sub.msgs.at(-1)).toEqual({ type: 'flights', flights: [a, b] });

    ptys[0]?.emitExit(0);
    await vi.waitFor(() =>
      expect(sub.msgs.at(-1)).toEqual({
        type: 'flight',
        flight: { ...a, exit: { exitCode: 0 }, status: 'exited' },
      }),
    );
    expect(sub.msgs).toHaveLength(3);
    expect(boardView(sub.msgs)).toEqual([{ ...a, exit: { exitCode: 0 }, status: 'exited' }, b]);

    registry.remove(a.id);
    expect(sub.msgs.at(-1)).toEqual({ type: 'flights', flights: [b] });
  });

  it('stops pushing the flight list after detachAll', () => {
    const { registry } = setup();
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.detachAll(sub);
    registry.create(CWD);
    expect(sub.msgs).toHaveLength(1);
  });

  it('drives status from hooks and records the session id and permission message', () => {
    const SID = 'deadbeef-0000-4000-8000-000000000009';
    const { registry, clock } = setup();
    const { id, status, statusSince } = registry.create(CWD);
    expect({ status, statusSince }).toEqual({ status: 'starting', statusSince: 1000 });

    clock.now = 2000;
    registry.hook(id, { hook_event_name: 'SessionStart', session_id: SID });
    // An id in another format is ignored: it could not be saved or resumed.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', session_id: 'not-a-uuid' });
    registry.hook(id, {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      message: 'Claude needs your permission to use Bash',
    });
    expect(registry.list()[0]).toMatchObject({
      status: 'needs-you',
      statusSince: 2000,
      sessionId: SID,
      notice: 'Claude needs your permission to use Bash',
    });

    registry.hook(id, { hook_event_name: 'PostToolUse' });
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(registry.list()[0]).toMatchObject({ status: 'done', notice: null });
    registry.seen(id);
    expect(registry.list()[0]?.status).toBe('idle');
  });

  it('records the files a flight edits, relative to its worktree, once each', async () => {
    const { registry } = setup();
    const worktree = { repo: CWD, path: `${CWD}-wt`, branch: 'constellation/x/api' };
    const { id } = registry.create(worktree.path, { worktree });
    const edit = (tool_name: string, file_path: string) =>
      registry.hook(id, { hook_event_name: 'PostToolUse', tool_name, tool_input: { file_path } });
    edit('Edit', path.join(worktree.path, 'src', 'refund.ts'));
    edit('Write', path.join(worktree.path, 'SRC', 'Refund.ts'));
    edit('Read', path.join(worktree.path, 'README.md'));
    edit('Write', path.join(CWD, 'outside.ts'));
    edit('MultiEdit', path.join('docs', 'refunds.md'));
    // Placed off the event loop, in the order of the hooks (#432).
    await vi.waitFor(() =>
      expect(registry.list()[0]?.touched).toEqual(['src/refund.ts', 'docs/refunds.md']),
    );
  });

  it('shows a notice while Claude asks a question, and clears it once answered', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' });
    expect(registry.list()[0]).toMatchObject({
      status: 'needs-you',
      notice: 'Claude is asking you a question',
    });
    registry.hook(id, { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' });
    expect(registry.list()[0]).toMatchObject({ status: 'working', notice: null });
  });

  it("keeps the question's notice when Claude Code's notification says only permission (#664)", () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    const ask = { tool_name: 'AskUserQuestion', tool_input: { questions: [] } };
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'PreToolUse', ...ask });
    registry.hook(id, { hook_event_name: 'PermissionRequest', ...ask });
    const notify = (message: string) =>
      registry.hook(id, {
        hook_event_name: 'Notification',
        notification_type: 'permission_prompt',
        message,
      });
    notify('Claude needs your permission');
    expect(registry.info(id)).toMatchObject({
      status: 'needs-you',
      notice: 'Claude is asking you a question',
    });
    // A notification that names a tool is about another call, and says so.
    notify('Claude needs your permission to use Bash');
    expect(registry.info(id).notice).toBe('Claude needs your permission to use Bash');
  });

  it('stays needs-you while one call waits on its prompt and another finishes (#174)', () => {
    const { registry, clock } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const push = { tool_name: 'Bash', tool_input: { command: 'git push' } };
    const read = { tool_name: 'Read', tool_input: { file_path: path.join(CWD, 'a.ts') } };
    clock.now = 3000;
    registry.hook(id, { hook_event_name: 'PreToolUse', ...push });
    registry.hook(id, { hook_event_name: 'PermissionRequest', ...push });
    expect(registry.info(id)).toMatchObject({
      status: 'needs-you',
      statusSince: 3000,
      notice: 'Claude needs your permission to use Bash',
    });

    // A parallel call (or a subagent's) starts and finishes: the prompt is still there.
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.hook(id, { hook_event_name: 'PreToolUse', ...read });
    registry.hook(id, { hook_event_name: 'PostToolUse', ...read });
    registry.hook(id, {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      message: 'Claude needs your permission to use Bash',
    });
    registry.hook(id, { hook_event_name: 'PostToolUse', ...read });
    expect(registry.info(id).status).toBe('needs-you');
    // One push beside the list sent on subscribing: the tool the turn is on is now Read.
    expect(sub.msgs).toHaveLength(2);
    expect(registry.info(id).tool).toBe('Read');

    registry.hook(id, { hook_event_name: 'PostToolUse', ...push });
    expect(registry.info(id)).toMatchObject({ status: 'working', notice: null });
  });

  it('forgets the calls that waited when the turn ends or the prompt is denied', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    const push = { tool_name: 'Bash', tool_input: { command: 'git push' } };
    const ask = () => {
      registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
      registry.hook(id, { hook_event_name: 'PermissionRequest', ...push });
      expect(registry.info(id).status).toBe('needs-you');
    };
    // Denied in the tile: no PostToolUse for it, only the end of its batch.
    ask();
    registry.hook(id, { hook_event_name: 'PostToolBatch' });
    expect(registry.info(id).status).toBe('working');
    // The turn ended while it waited (Esc, then the next prompt): nothing is left over, so a
    // prompt heard of only through its notification clears on the next tool event.
    ask();
    registry.hook(id, { hook_event_name: 'Stop' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'Notification', notification_type: 'elicitation_dialog' });
    registry.hook(id, { hook_event_name: 'PostToolUse', tool_name: 'Read' });
    expect(registry.info(id).status).toBe('working');
  });

  it('goes back to work when a permission is answered in the app', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const push = {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'git push' },
    };
    const clean = {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'git clean' },
    };
    registry.hook(id, push);
    registry.hook(id, clean);
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.permissionAnswered(id, push);
    expect(registry.info(id).status).toBe('needs-you');
    expect(sub.msgs).toHaveLength(1);
    registry.permissionAnswered(id, clean);
    expect(registry.info(id).status).toBe('working');
    expect(sub.msgs).toHaveLength(2);
    // Its PostToolUse, when the tool has run, changes nothing more.
    registry.hook(id, { ...clean, hook_event_name: 'PostToolUse' });
    expect(sub.msgs).toHaveLength(2);
    expect(() => registry.permissionAnswered('nope', push)).not.toThrow();
  });

  it("keeps the start of Claude's last message when a run finishes, until the next prompt", () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, {
      hook_event_name: 'Stop',
      last_assistant_message: '\n  All   tests pass.\nDetails follow.',
    });
    expect(registry.list()[0]).toMatchObject({ status: 'done', summary: 'All tests pass.' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.list()[0]?.summary).toBeUndefined();
  });

  it('keeps what still runs in the background until the next prompt, and holds a queued one (#544)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const running = [{ type: 'subagent', description: 'Sleep 20 and reply' }];
    registry.hook(id, { hook_event_name: 'Stop', background_tasks: running });
    expect(registry.info(id)).toMatchObject({ status: 'background', background: running });
    // Not typed into while that work runs: held for the turn's real end.
    expect(registry.promptFlights([id], 'next', true).queued).toEqual([id]);
    const pastes = () => pty.writes.filter((w) => w.startsWith('\u001b[200~'));
    expect(pastes()).toEqual([]);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).background).toBeUndefined();
    registry.hook(id, { hook_event_name: 'Stop', background_tasks: [] });
    expect(registry.info(id)).toMatchObject({ status: 'done' });
    expect(registry.info(id).background).toBeUndefined();
    expect(pastes()).toEqual(['\u001b[200~next\u001b[201~']);
  });

  it('marks a turn that ended on a question, until the next prompt (#571)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const running = [{ type: 'subagent', description: 'Run the suite' }];
    registry.hook(id, {
      hook_event_name: 'Stop',
      background_tasks: running,
      last_assistant_message: 'Started the suite.\nShould I also bump the version?',
    });
    expect(registry.info(id)).toMatchObject({ status: 'background', asked: true });
    // A tool call of its subagent keeps it.
    registry.hook(id, { hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    expect(registry.info(id).asked).toBe(true);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).asked).toBeUndefined();
    registry.hook(id, { hook_event_name: 'Stop', last_assistant_message: 'Bumped it.' });
    expect(registry.info(id).asked).toBeUndefined();
  });

  it('shows a flight setting up until its setup command ends, or its turn does (#639)', () => {
    const registry = new FlightRegistry(() => new FakePty(), {
      isDirectory: () => true,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const hook = (id: string, p: Partial<HookPayload> & Pick<HookPayload, 'hook_event_name'>) =>
      registry.hook(id, p as HookPayload);
    const start = () => registry.create(CWD, { prompt: 'x', settingUp: true }).id;
    const settingUp = (id: string) => registry.info(id).settingUp;
    const ran = start();
    hook(ran, { hook_event_name: 'UserPromptSubmit' });
    hook(ran, { hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    hook(ran, { hook_event_name: 'PostToolUse', tool_name: 'Read' });
    hook(ran, { hook_event_name: 'PostToolUse', tool_name: 'Bash', agent_id: 'a1' });
    expect(settingUp(ran)).toBe(true);
    hook(ran, { hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    expect(settingUp(ran)).toBeUndefined();
    const failed = start();
    hook(failed, { hook_event_name: 'PostToolUseFailure', tool_name: 'PowerShell' });
    expect(settingUp(failed)).toBeUndefined();
    const ended = start();
    hook(ended, { hook_event_name: 'Stop' });
    expect(settingUp(ended)).toBeUndefined();
  });

  it('shows a resumed flight as cut off until its next prompt (#553)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const { id } = registry.create(CWD, { interrupted: true });
    registry.hook(id, { hook_event_name: 'SessionStart' });
    expect(registry.info(id).interrupted).toBe(true);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).interrupted).toBeUndefined();
  });

  it('takes a prompt with only shells running in the background, held or sent (#555)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'SessionStart' });
    const pastes = () => pty.writes.filter((w) => w.startsWith('\u001b[200~'));
    // A prompt held for the end of the turn goes in at a Stop that leaves only a shell running.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.promptFlights([id], 'held', true).queued).toEqual([id]);
    const shell = [{ type: 'shell', description: 'pnpm dev' }];
    registry.hook(id, { hook_event_name: 'Stop', background_tasks: shell });
    expect(registry.info(id)).toMatchObject({ status: 'background', background: shell });
    expect(pastes()).toEqual(['\u001b[200~held\u001b[201~']);
    // A shell that never ends does not keep a prompt out.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'Stop', background_tasks: shell });
    expect(registry.promptFlights([id], 'answer', false).sent).toEqual([id]);
    // A subagent still running does: its finish starts a turn of its own.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, {
      hook_event_name: 'Stop',
      background_tasks: [...shell, { type: 'subagent', description: 'Review' }],
    });
    expect(registry.promptFlights([id], 'no', false).skipped).toEqual([
      { id, status: 'background' },
    ]);
  });

  it('types a held prompt when a turn ends with a schedule set, which waits at its prompt (#546)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.promptFlights([id], 'next', true);
    registry.hook(id, { hook_event_name: 'Stop', session_crons: 1 });
    expect(registry.info(id).status).toBe('scheduled');
    expect(pty.writes.filter((w) => w.startsWith('\u001b[200~'))).toEqual([
      '\u001b[200~next\u001b[201~',
    ]);
  });

  it('keeps the running turn, its tool, and the count of turns from hooks (#197)', () => {
    const { registry, clock } = setup();
    const { id } = registry.create(CWD);
    expect(registry.info(id)).not.toHaveProperty('turns');
    clock.now = 2000;
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id)).toMatchObject({ turnSince: 2000, turns: 1 });
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.hook(id, { hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    expect(registry.info(id).tool).toBe('Bash');
    // The same tool again, and a tool finishing, push nothing.
    registry.hook(id, { hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    registry.hook(id, { hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    expect(sub.msgs).toHaveLength(2);
    registry.hook(id, { hook_event_name: 'Stop' });
    const done = registry.info(id);
    expect(done).toMatchObject({ status: 'done', turns: 1 });
    expect(done.turnSince).toBeUndefined();
    expect(done.tool).toBeUndefined();
    // Kept as undefined, never deleted: a delete makes every later copy of the info slow (#432).
    expect(Object.keys(done)).toContain('turnSince');
    clock.now = 9000;
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id)).toMatchObject({ turnSince: 9000, turns: 2 });
  });

  it('ends the turn when the flight exits mid-turn', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    ptys[0]?.emitExit(1);
    await vi.waitFor(() => expect(registry.info(id).status).toBe('error'));
    const info = registry.info(id);
    expect(info).toMatchObject({ turns: 1 });
    expect(info.turnSince).toBeUndefined();
    expect(info.tool).toBeUndefined();
  });

  it('keeps why a turn ended on an API error until the next prompt (#300)', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      error_details: '5-hour limit reached \n resets 3pm',
    });
    expect(registry.info(id)).toMatchObject({
      status: 'done',
      turnError: 'Usage limit reached: 5-hour limit reached resets 3pm',
    });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id)).not.toHaveProperty('turnError');
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'something_new' });
    expect(registry.info(id).turnError).toBe('The turn ended on an API error');
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(registry.info(id)).not.toHaveProperty('turnError');
  });

  it('summarize cuts a long first line and ignores empty messages', () => {
    expect(summarize('x'.repeat(500))).toBe(`${'x'.repeat(SUMMARY_LENGTH - 3)}...`);
    // An emoji at the cut is left out whole, not half of it (#616).
    expect(summarize(`${'x'.repeat(SUMMARY_LENGTH - 4)}😀 done`)).toBe(
      `${'x'.repeat(SUMMARY_LENGTH - 4)}...`,
    );
    expect(summarize(' \r\n ')).toBeUndefined();
  });

  it('sends each flight once for a burst of changes, as it is after the last (#340)', async () => {
    const registry = new FlightRegistry(() => new FakePty(), { isDirectory: () => true });
    const a = registry.create(CWD);
    const b = registry.create(CWD);
    await new Promise((r) => setImmediate(r));
    const sub = collector();
    registry.subscribeFlights(sub);
    const changes: number[] = [];
    registry.onChange(() => changes.push(1));
    for (const id of [a.id, b.id]) {
      registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
      registry.hook(id, { hook_event_name: 'PreToolUse' });
    }
    registry.setName(a.id, 'api');
    // Change listeners still hear each change at once.
    expect(changes.length).toBeGreaterThanOrEqual(3);
    const before = sub.msgs.length;
    await new Promise((r) => setImmediate(r));
    const sent = sub.msgs.slice(before);
    expect(sent.map((m) => (m.type === 'flight' ? m.flight.id : m.type))).toEqual([a.id, b.id]);
    const board = boardView(sub.msgs);
    expect(board.find((f) => f.id === a.id)).toMatchObject({ name: 'api', status: 'working' });
    expect(board.find((f) => f.id === b.id)).toMatchObject({ status: 'working' });
  });

  it('checks each flight against the board schema once per change, not on every push (#340)', () => {
    const { registry } = setup();
    const a = registry.create(CWD);
    registry.create(CWD);
    registry.create(CWD);
    const sub = collector();
    registry.subscribeFlights(sub);
    const checks = vi.spyOn(FlightInfoSchema, 'safeParse');
    registry.setName(a.id, 'api');
    expect(checks).toHaveBeenCalledTimes(1);
    expect(sub.msgs.at(-1)).toMatchObject({ type: 'flight', flight: { id: a.id, name: 'api' } });
    // A new board gets the whole list, from what was checked already.
    registry.subscribeFlights(collector());
    expect(checks).toHaveBeenCalledTimes(1);
    checks.mockRestore();
  });

  it('sends the whole list when a changed flight cannot be read, without that flight', () => {
    const { registry } = setup();
    const a = registry.create(CWD);
    const b = registry.create(CWD);
    const sub = collector();
    registry.subscribeFlights(sub);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A name the board schema refuses and that cannot be left out: the flight is left out.
    registry.setName(a.id, 5 as unknown as string);
    logged.mockRestore();
    const last = sub.msgs.at(-1);
    expect(last?.type).toBe('flights');
    expect(last?.type === 'flights' && last.flights.map((f) => f.id)).toEqual([b.id]);
  });

  it('pushes the list only when a hook changes something, and ignores unknown flights', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.hook(id, { hook_event_name: 'PreToolUse' });
    registry.hook(id, { hook_event_name: 'PostToolUse' });
    registry.hook('nope', { hook_event_name: 'Stop' });
    expect(sub.msgs).toHaveLength(1);
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(sub.msgs).toHaveLength(2);
  });

  it('keeps its own state and its subscribers when a listener throws', async () => {
    // Listeners run inside hook requests and PTY exit events. One that throws must not lose the
    // status change, fail the hook, or escape from the exit event, where nothing would catch it.
    const { registry, ptys } = setup();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const later: string[] = [];
    registry.onChange(() => {
      throw new Error('change listener');
    });
    registry.onChange(() => later.push('change'));
    registry.onHook(() => {
      throw new Error('hook listener');
    });
    registry.onHook((_, payload) => later.push(payload.hook_event_name));
    const sub = collector();
    registry.subscribeFlights(sub);

    const { id } = registry.create(CWD);
    expect(sub.msgs.at(-1)).toMatchObject({ flights: [{ id, status: 'starting' }] });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).status).toBe('working');
    expect(boardView(sub.msgs)).toMatchObject([{ status: 'working' }]);
    ptys[0]?.emitExit(0);
    await vi.waitFor(() => expect(registry.info(id).status).toBe('exited'));
    expect(boardView(sub.msgs)).toMatchObject([{ status: 'exited' }]);
    expect(later).toEqual(['change', 'UserPromptSubmit', 'change', 'change']);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('moves to exited or error on PTY exit and ignores later hooks', async () => {
    const { registry, ptys } = setup();
    const a = registry.create(CWD);
    const b = registry.create(CWD);
    ptys[0]?.emitExit(0);
    ptys[1]?.emitExit(3);
    await vi.waitFor(() =>
      expect(registry.list().map((f) => f.status)).toEqual(['exited', 'error']),
    );
    registry.hook(a.id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.list().map((f) => f.status)).toEqual(['exited', 'error']);
    expect(b.id).not.toBe(a.id);
  });

  it('marks a crashed flight seen once the user focuses it, keeping its error status', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    ptys[0]?.emitExit(1);
    await vi.waitFor(() => expect(registry.info(id).status).toBe('error'));
    expect(registry.info(id).crashSeen).toBe(false);
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.seen(id);
    expect(registry.info(id)).toMatchObject({ status: 'error', crashSeen: true });
    expect(sub.msgs).toHaveLength(2);
    registry.seen(id);
    expect(sub.msgs).toHaveLength(2);
  });

  it('never marks a running flight crash-seen', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    registry.seen(id);
    expect(registry.info(id).crashSeen).toBe(false);
  });

  it('marks a conversation on the first prompt, and from the start when resumed', () => {
    const { registry } = setup();
    const fresh = registry.create(CWD);
    expect(fresh.hasConversation).toBe(false);
    registry.hook(fresh.id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.list()[0]?.hasConversation).toBe(true);
    const resumed = registry.create(CWD, {
      resumeSessionId: 'deadbeef-0000-4000-8000-000000000001',
    });
    expect(resumed).toMatchObject({
      hasConversation: true,
      sessionId: 'deadbeef-0000-4000-8000-000000000001',
    });
  });

  it('ignores resize and input for a PTY that exited before its exit event arrived', () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const pty = ptys[0];
    if (!pty) throw new Error('no pty');
    pty.resize = () => {
      throw new Error('Cannot resize a pty that has already exited');
    };
    pty.write = () => {
      throw new Error('Cannot write to a pty that has already exited');
    };
    expect(() => registry.resize(id, 100, 40)).not.toThrow();
    expect(() => registry.input(id, 'x')).not.toThrow();
  });

  it('mutes and unmutes a flight, pushing the list only on a change', () => {
    const { registry } = setup();
    const { id, muted } = registry.create(CWD);
    expect(muted).toBe(false);
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.setMuted(id, true);
    registry.setMuted(id, true);
    expect(sub.msgs).toHaveLength(2);
    expect(registry.list()[0]?.muted).toBe(true);
    expect(registry.create(CWD, { muted: true }).muted).toBe(true);
  });

  it('keeps a flight hands off and gives it back, pushing the list only on a change (#538)', () => {
    const { registry } = setup();
    const { id, handsOff } = registry.create(CWD);
    expect(handsOff).toBeUndefined();
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.setHandsOff(id, true);
    registry.setHandsOff(id, true);
    expect(sub.msgs).toHaveLength(2);
    expect(registry.info(id).handsOff).toBe(true);
    registry.setHandsOff(id, false);
    expect(registry.info(id).handsOff).toBeUndefined();
    expect(registry.create(CWD, { handsOff: true }).handsOff).toBe(true);
  });

  it('renames a flight and back to its folder name, pushing the list only on a change', () => {
    const { registry } = setup();
    const { id, name } = registry.create(CWD);
    expect(name).toBeNull();
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.setName(id, 'api tests');
    registry.setName(id, 'api tests');
    expect(sub.msgs).toHaveLength(2);
    expect(registry.info(id).name).toBe('api tests');
    registry.setName(id, null);
    expect(registry.info(id).name).toBeNull();
    expect(() => registry.setName('nope', 'x')).toThrow(/no longer on the board/);
  });

  it('ignores a hook that arrives after the flight exited, listeners included', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const heard: string[] = [];
    registry.onHook((_id, payload) => heard.push(payload.hook_event_name));
    ptys[0]?.emitExit(0);
    await vi.waitFor(() => expect(registry.info(id).exit).not.toBeNull());
    const before = registry.info(id);
    const sub = collector();
    registry.subscribeFlights(sub);

    registry.hook(id, { hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
    registry.hook(id, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Write',
      tool_input: { file_path: path.join(CWD, 'late.ts') },
      session_id: 'deadbeef-0000-4000-8000-00000000000a',
    });
    registry.hook(id, { hook_event_name: 'Stop', last_assistant_message: 'Late.' });
    expect(heard).toEqual([]);
    expect(registry.info(id)).toEqual(before);
    expect(sub.msgs).toHaveLength(1);
  });

  it('does not count a flight as stopped when the kill fails', async () => {
    const { registry, ptys } = setup();
    const { id } = registry.create(CWD);
    const pty = ptys[0];
    if (!pty) throw new Error('no pty');
    pty.kill = () => {
      throw new Error('access denied');
    };
    expect(() => registry.stop(id)).toThrow('access denied');
    expect(registry.info(id).stopped).toBe(false);
    // It is still running, so a crash later is a crash.
    pty.emitExit(1);
    await vi.waitFor(() => expect(registry.info(id).status).toBe('error'));
    // A kill that only lost the race with the exit is still the user's stop.
    const { id: second } = registry.create(CWD);
    const other = ptys[1];
    if (!other) throw new Error('no pty');
    other.kill = () => {
      throw new Error('Cannot kill a pty that has already exited');
    };
    registry.stop(second);
    expect(registry.info(second).stopped).toBe(true);
  });

  it('throws on unknown flights and kills live ptys on shutdown', () => {
    const { registry, ptys } = setup();
    expect(() => registry.input('nope', 'x')).toThrow(/no longer on the board/);
    registry.create(CWD);
    registry.shutdown();
    expect(ptys[0]?.killed).toBe(true);
  });

  it('kills every live pty on shutdown, even when one throws', () => {
    const { registry, ptys } = setup();
    registry.create(CWD);
    registry.create(CWD);
    registry.create(CWD);
    const exited = ptys[0] as FakePty;
    exited.kill = () => {
      throw new Error('Cannot kill a pty that has already exited');
    };
    const broken = ptys[1] as FakePty;
    broken.kill = () => {
      throw new Error('Access is denied.');
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => registry.shutdown()).not.toThrow();
      expect(ptys[2]?.killed).toBe(true);
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
});

describe('launch options', () => {
  it('names and colors flights, cycling the palette when no color is given', () => {
    const registry = new FlightRegistry(() => new FakePty(), { isDirectory: () => true });
    const a = registry.create(CWD, { name: 'api' });
    const b = registry.create(CWD);
    const c = registry.create(CWD, { color: '#123456' });
    expect([a.name, b.name]).toEqual(['api', null]);
    expect([a.color, b.color, c.color]).toEqual([FLIGHT_COLORS[0], FLIGHT_COLORS[1], '#123456']);
  });

  it('types the first prompt once, at the first SessionStart, then presses Enter', () => {
    const pty = new FakePty();
    const timers: (() => void)[] = [];
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: (fn) => timers.push(fn),
    });
    const { id } = registry.create(CWD, { prompt: 'line one\r\nline two\u001b[201~x' });
    expect(pty.writes).toEqual([]);
    registry.hook(id, { hook_event_name: 'SessionStart', session_id: 'abc' });
    expect(pty.writes).toEqual(['\u001b[200~line one\nline two[201~x\u001b[201~']);
    for (const fn of timers.splice(0)) fn();
    expect(pty.writes.at(-1)).toBe('\r');
    registry.hook(id, { hook_event_name: 'SessionStart', session_id: 'abc' });
    expect(pty.writes).toHaveLength(2);
    expect(timers).toHaveLength(0);
  });

  it('flags a flight whose hooks never arrive, and clears it on the first hook', () => {
    const timers: { fn: () => void; ms: number }[] = [];
    const registry = new FlightRegistry(() => new FakePty(), {
      isDirectory: () => true,
      now: Date.now,
      later: (fn, ms) => timers.push({ fn, ms }),
    });
    const quiet = registry.create(CWD);
    const hooked = registry.create(CWD);
    registry.hook(hooked.id, { hook_event_name: 'SessionStart' });
    expect(timers.map((t) => t.ms)).toEqual([HOOKS_MISSING_MS, HOOKS_MISSING_MS]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const { fn } of timers.splice(0)) fn();
    expect(registry.info(quiet.id).hooksMissing).toBe(true);
    expect(registry.info(hooked.id).hooksMissing).toBe(false);
    // Said in daemon.log for the quiet one only (#462).
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining(`no hook has reached flight ${quiet.id}`),
    ]);
    warn.mockRestore();
    registry.hook(quiet.id, { hook_event_name: 'SessionStart' });
    expect(registry.info(quiet.id)).toMatchObject({ hooksMissing: false, status: 'idle' });
  });

  it("opens Claude Code's list of past conversations, then is a flight like any other (#645)", async () => {
    const timers: (() => void)[] = [];
    const spawned: string[][] = [];
    const ptys: FakePty[] = [];
    const registry = new FlightRegistry(
      ({ args }) => {
        spawned.push(args);
        ptys.push(new FakePty());
        return ptys.at(-1) as FakePty;
      },
      { isDirectory: () => true, later: (fn) => void timers.push(fn) },
    );
    const args = ['--model', 'opus'];
    const SID = 'deadbeef-0000-4000-8000-000000000009';
    const { id } = registry.create(CWD, { args, conversation: 'pick' });
    // Last, so no flag's value can be taken for a session id.
    expect(spawned[0]).toEqual(['--model', 'opus', '--resume']);
    for (const fn of timers.splice(0)) fn();
    expect(registry.info(id)).toMatchObject({ args, choosing: true, hooksMissing: false });

    registry.hook(
      id,
      HookPayload.parse({ hook_event_name: 'SessionStart', source: 'resume', session_id: SID }),
    );
    expect(registry.info(id)).toMatchObject({
      status: 'idle',
      sessionId: SID,
      hasConversation: true,
    });
    expect(registry.info(id).choosing).toBeUndefined();

    registry.create(CWD, { conversation: 'latest' });
    expect(spawned[1]).toEqual(['--continue']);

    // Esc in the list exits with code 1: not a crash, and Start again opens the list again.
    const left = registry.create(CWD, { conversation: 'pick' });
    ptys[2]?.emitExit(1);
    await vi.waitFor(() => expect(registry.info(left.id).status).toBe('exited'));
    const info = registry.info(left.id);
    expect(info).toMatchObject({ stopped: false, choosing: true });
    expect(restartOptions(info)).toMatchObject({ conversation: 'pick' });
    expect(() => registry.create(CWD, { conversation: 'pick', prompt: 'Hi' })).toThrow(
      'first prompt',
    );
    expect(() => registry.create(CWD, { conversation: 'pick', resumeSessionId: 'abc' })).toThrow(
      'plain flight',
    );
  });

  it('starts the sign-in flight with no flags or hooks, and never flags its hooks missing (#335)', () => {
    const timers: (() => void)[] = [];
    const spawned: { args: string[]; signIn?: boolean }[] = [];
    const registry = new FlightRegistry(
      ({ args, signIn }) => {
        spawned.push({ args, ...(signIn ? { signIn } : {}) });
        return new FakePty();
      },
      {
        isDirectory: () => true,
        now: Date.now,
        later: (fn) => timers.push(fn),
        noSessionStart: true,
      },
    );
    const flight = registry.create(CWD, { signIn: true, name: 'Sign in to Claude Code' });
    expect(spawned).toEqual([{ args: [], signIn: true }]);
    expect(flight).toMatchObject({ signIn: true, args: [], promptPending: false });
    expect(flight).not.toHaveProperty('sessionStartMissing');
    for (const fn of timers.splice(0)) fn();
    expect(registry.info(flight.id).hooksMissing).toBe(false);
  });

  it.each([
    { args: ['--model', 'opus'] },
    { prompt: 'hi' },
    { resumeSessionId: 'abc' },
    { constellation: { id: '00000000-0000-4000-8000-000000000000', name: 'x' } },
  ])('refuses a sign-in flight with %j', (extra) => {
    const { registry, spawned } = setup();
    expect(() => registry.create(CWD, { signIn: true, ...extra })).toThrow(FlightError);
    expect(spawned).toEqual([]);
  });

  it('marks a turn that failed for want of a sign-in, until a turn goes through (#335)', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'authentication_failed' });
    expect(registry.info(id)).toMatchObject({
      signedOut: true,
      turnError: 'Claude Code is not signed in',
    });
    registry.hook(id, { hook_event_name: 'PostToolUse' });
    expect(registry.info(id).signedOut).toBe(true);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id)).not.toHaveProperty('signedOut');
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'rate_limit' });
    expect(registry.info(id)).not.toHaveProperty('signedOut');
  });

  it('says at once when SessionStart cannot arrive, until one does', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: () => {},
      noSessionStart: true,
    });
    const { id, sessionStartMissing, hooksMissing } = registry.create(CWD, { prompt: 'fix it' });
    expect({ sessionStartMissing, hooksMissing }).toEqual({
      sessionStartMissing: true,
      hooksMissing: false,
    });
    // The other hooks need no curl: one arriving leaves the flag as it is.
    registry.hook(id, { hook_event_name: 'Notification' });
    expect(registry.info(id).sessionStartMissing).toBe(true);
    registry.hook(id, { hook_event_name: 'SessionStart' });
    expect(registry.info(id).sessionStartMissing).toBeUndefined();
    expect(pty.writes).toEqual(['\u001b[200~fix it\u001b[201~']);
    const found = new FlightRegistry(() => new FakePty(), { isDirectory: () => true });
    expect(found.create(CWD).sessionStartMissing).toBeUndefined();
  });

  function promptRegistry() {
    const pty = new FakePty();
    const timers: (() => void)[] = [];
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: (fn) => timers.push(fn),
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    return { pty, timers, registry };
  }

  it('types a pending first prompt by hand once, and not again once Claude took it', () => {
    const { pty, timers, registry } = promptRegistry();
    const { id, promptPending } = registry.create(CWD, { prompt: 'fix it' });
    expect(promptPending).toBe(true);
    registry.sendPrompt(id);
    expect(pty.writes).toEqual(['\u001b[200~fix it\u001b[201~']);
    expect(registry.info(id).promptPending).toBe(false);
    for (const fn of timers.splice(0)) fn();
    expect(pty.writes.at(-1)).toBe('\r');
    registry.sendPrompt(id);
    expect(pty.writes).toHaveLength(2);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'SessionStart' });
    expect(pty.writes).toHaveLength(2);
    expect(registry.create(CWD).promptPending).toBe(false);
  });

  it('stops saying a first prompt is waiting once the user sent a prompt of their own', () => {
    // SessionStart is the one hook that needs curl, so it can be the only one missing. The first
    // prompt is then never typed, and the user's own prompt drops it: nothing is waiting any more
    // (a Director's notes are held back for as long as the flag says one is).
    const { pty, registry } = promptRegistry();
    const { id } = registry.create(CWD, { prompt: 'fix it' });
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id)).toMatchObject({ promptPending: false, status: 'working' });
    expect(sub.msgs.at(-1)).toMatchObject({ type: 'flight', flight: { promptPending: false } });
    registry.hook(id, { hook_event_name: 'SessionStart' });
    expect(pty.writes).toEqual([]);
  });

  it('types a hand-sent first prompt again at SessionStart if Claude never took it', () => {
    // Sent by hand while Claude's folder trust prompt was showing: the dialog swallowed it.
    const { pty, timers, registry } = promptRegistry();
    const { id } = registry.create(CWD, { prompt: 'fix it' });
    registry.sendPrompt(id);
    for (const fn of timers.splice(0)) fn();
    registry.hook(id, { hook_event_name: 'SessionStart' });
    expect(pty.writes.filter((w) => w.includes('fix it'))).toHaveLength(2);
  });

  it('types one follow-up prompt into idle and done flights only, and names the rest', async () => {
    const ptys: FakePty[] = [];
    const timers: (() => void)[] = [];
    const registry = new FlightRegistry(
      () => {
        const p = new FakePty();
        ptys.push(p);
        return p;
      },
      { isDirectory: () => true, now: Date.now, later: (fn) => timers.push(fn) },
    );
    const idle = registry.create(CWD).id;
    const done = registry.create(CWD).id;
    const blocked = registry.create(CWD).id;
    const working = registry.create(CWD).id;
    const starting = registry.create(CWD).id;
    const exited = registry.create(CWD).id;
    for (const id of [idle, done, blocked, working, exited]) {
      registry.hook(id, { hook_event_name: 'SessionStart' });
    }
    registry.hook(done, { hook_event_name: 'Stop' });
    registry.hook(blocked, {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
    });
    registry.hook(working, { hook_event_name: 'UserPromptSubmit' });
    ptys[5]?.emitExit(0);
    await vi.waitFor(() => expect(registry.info(exited).status).toBe('exited'));
    timers.splice(0);

    const result = registry.promptFlights(
      [idle, done, blocked, working, starting, exited, 'gone', idle],
      'run the tests\nand commit',
    );
    expect(result.sent).toEqual([idle, done]);
    expect(result.skipped).toEqual([
      { id: blocked, status: 'needs-you' },
      { id: working, status: 'working' },
      { id: starting, status: 'starting' },
      { id: exited, status: 'exited' },
      { id: 'gone', status: null },
    ]);
    const paste = '\u001b[200~run the tests\nand commit\u001b[201~';
    expect(ptys[0]?.writes).toEqual([paste]);
    expect(ptys[1]?.writes).toEqual([paste]);
    for (const p of ptys.slice(2)) expect(p.writes).toEqual([]);
    for (const fn of timers.splice(0)) fn();
    expect(ptys[0]?.writes.at(-1)).toBe('\r');
    expect(ptys[1]?.writes.at(-1)).toBe('\r');
  });

  it('queues a prompt for a working flight and types it when its turn ends (#344)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const pastes = () => pty.writes.filter((w) => w.startsWith('\u001b[200~'));

    // Without hold it is skipped, as before.
    expect(registry.promptFlights([id], 'run the tests').skipped).toEqual([
      { id, status: 'working' },
    ]);
    expect(registry.promptFlights([id], 'run the tests', true)).toEqual({
      sent: [],
      skipped: [],
      queued: [id],
    });
    registry.promptFlights([id], 'then open a PR', true);
    expect(registry.info(id).queued).toBe(true);
    expect(pastes()).toEqual([]);
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(pastes()).toEqual(['\u001b[200~run the tests\n\nthen open a PR\u001b[201~']);
    expect(registry.info(id).queued).toBeUndefined();
  });

  it('does not hold a resend of the prompt it has just typed (#620)', () => {
    const pty = new FakePty();
    let now = 1_000_000;
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: () => now,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    expect(registry.promptFlights([id], 'run the tests', true).sent).toEqual([id]);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    // The answer was lost and the same request comes again: it was typed, so nothing is held.
    expect(registry.promptFlights([id], 'run the tests', true)).toEqual({
      sent: [id],
      skipped: [],
      queued: [],
    });
    expect(registry.info(id).queued).toBeUndefined();
    // Other text is held, and so is the same text sent much later.
    expect(registry.promptFlights([id], 'then open a PR', true).queued).toEqual([id]);
    now += 91_000;
    expect(registry.promptFlights([id], 'run the tests', true).queued).toEqual([id]);
  });

  it('has one rule for typing: what FlightDirector types also waits while the user types (#426)', () => {
    const pty = new FakePty();
    let now = 1_000_000;
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: () => now,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const pastes = () => pty.writes.filter((w) => w.startsWith('\u001b[200~'));
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    // The user is typing in the tile: FlightDirector's own prompt is skipped, the user's is not.
    registry.input(id, 'half a prompt');
    expect(registry.promptFlights([id], 'from the Assistant', false, true).skipped).toEqual([
      { id, status: 'working' },
    ]);
    expect(pastes()).toEqual([]);
    expect(registry.promptFlights([id], 'from the app').sent).toEqual([id]);
    // A prompt just typed is not taken yet: everyone waits.
    expect(registry.promptFlights([id], 'again').sent).toEqual([]);
    now += 60_000;
    registry.input(id, '\r');
    expect(registry.promptFlights([id], 'later', false, true).sent).toEqual([id]);
  });

  it('keeps one retry of a queued prompt while the user types, and lets a closed flight go', async () => {
    const pty = new FakePty();
    const timers: (() => void)[] = [];
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: (fn) => void timers.push(fn),
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const pastes = () => pty.writes.filter((w) => w.startsWith('\u001b[200~'));
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    timers.splice(0);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.promptFlights([id], 'next', true);
    registry.input(id, 'half a prompt');
    // The turn ends while the user types: tried again later, once, however many events come.
    registry.hook(id, { hook_event_name: 'Stop' });
    registry.hook(id, { hook_event_name: 'Notification', notification_type: 'idle_prompt' });
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(timers).toHaveLength(1);
    expect(pastes()).toEqual([]);
    // Still typing when it fires: one more retry, not two.
    (timers.shift() as () => void)();
    expect(timers).toHaveLength(1);
    // Exited and closed meanwhile: its timer finds nothing and types nothing.
    pty.emitExit(0);
    await vi.waitFor(() => expect(registry.info(id).exit).toBeTruthy());
    registry.remove(id);
    (timers.shift() as () => void)();
    expect(pastes()).toEqual([]);
    expect(timers).toHaveLength(0);
  });

  it("keeps a background agent's prompt needs-you past the turn, and types nothing into it (#681)", () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const pastes = () => pty.writes.filter((w) => w.startsWith('\u001b[200~'));
    const id = registry.create(CWD).id;
    const agent = { agent_id: 'bg-1', agent_type: 'general-purpose' };
    const call = { tool_name: 'Bash', tool_input: { command: 'rg -n Invoke-SAWsl core' } };
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'PermissionRequest', ...call, ...agent });
    expect(registry.info(id)).toMatchObject({
      status: 'needs-you',
      notice: 'The general-purpose agent needs your permission to use Bash',
    });
    registry.promptFlights([id], 'then open a PR', true);
    // The main agent's turn ends with the agent still running and still asking.
    const running = [{ id: 't1', type: 'subagent', status: 'running', description: 'Search' }];
    registry.hook(id, { hook_event_name: 'Stop', background_tasks: running });
    registry.hook(id, {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      message: 'Claude needs your permission to use Bash',
    });
    expect(registry.info(id)).toMatchObject({
      status: 'needs-you',
      notice: 'The general-purpose agent needs your permission to use Bash',
    });
    expect(registry.waitingTools(id)).toEqual(['Bash']);
    // Nothing is typed on top of the open prompt: an Enter would answer it.
    expect(pastes()).toEqual([]);
    expect(registry.promptFlights([id], 'go on').skipped).toEqual([{ id, status: 'needs-you' }]);
    // Allowed in the tile: it runs, and the flight is back to its background work.
    registry.hook(id, { hook_event_name: 'PostToolUse', ...call, ...agent });
    expect(registry.info(id)).toMatchObject({ status: 'background', notice: null });
    expect(registry.waitingTools(id)).toEqual([]);
  });

  it('holds a prompt of the Assistant’s for the end of the turn, and says what came of it (#707)', () => {
    const { registry, ptys } = setup();
    const id = registry.create(CWD).id;
    const ends: [string, string][] = [];
    registry.onAssistantQueue((flightId, end) => ends.push([flightId, end]));
    const typed = () => ptys[0]?.writes.filter((w) => w.startsWith('\u001b[200~')) ?? [];
    registry.hook(id, { hook_event_name: 'SessionStart' });
    // At rest nothing ends a turn, so nothing is held.
    expect(registry.queueFor(id, 'go')).toBe(false);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.queueFor(id, 'go')).toBe(true);
    expect(registry.info(id).queued).toBe(true);
    expect(typed()).toEqual([]);
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(typed()).toEqual(['\u001b[200~go\u001b[201~']);
    // The user cancels it.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.queueFor(id, 'again');
    registry.cancelQueued(id);
    // Kept to the user: the Assistant's goes, the user's own stays, with nothing said of it.
    registry.queueFor(id, 'more');
    registry.setHandsOff(id, true);
    expect(registry.info(id).queued).toBeUndefined();
    registry.setHandsOff(id, false);
    registry.promptFlights([id], 'mine', true);
    registry.setHandsOff(id, true);
    expect(registry.info(id).queued).toBe(true);
    expect(ends).toEqual([
      [id, 'typed'],
      [id, 'cancelled'],
      [id, 'cancelled'],
    ]);
    // A turn that ends on an error takes the prompt with it (#783).
    registry.setHandsOff(id, false);
    registry.cancelQueued(id);
    ends.length = 0;
    registry.queueFor(id, 'last');
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'server_error' });
    expect(ends).toEqual([[id, 'failed']]);
  });

  it('keeps a call that was not run until the user has read it (#705)', () => {
    const { registry } = setup();
    const id = registry.create(CWD).id;
    const before = Date.now();
    // The terminal's own reports are no key press.
    registry.input(id, '\u001b[I');
    registry.input(id, '\u001b[<64;10;5M');
    expect(registry.typedSince(id, before)).toBe(false);
    registry.input(id, '\u001b[A');
    expect(registry.typedSince(id, 0)).toBe(true);
    registry.setLapsed(id, { tool: 'Bash', summary: 'rm -rf a/*', allowed: false });
    expect(registry.info(id).lapsed).toMatchObject({ tool: 'Bash', summary: 'rm -rf a/*' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).lapsed).toBeDefined();
    registry.dismissLapsed(id);
    expect(registry.info(id).lapsed).toBeUndefined();
  });

  it('stops a countdown with a key that is not the user’s, and says when an Allow was not taken (#718)', async () => {
    const { registry, ptys } = setup();
    const id = registry.create(CWD).id;
    const before = Date.now();
    const pty = ptys[0] as FakePty;
    pty.emitData(
      [
        '─'.repeat(60),
        ' ⚠ Claude Code will automatically block this request in 1:57, to avoid holding up',
        ' ❯ 1. Yes',
        '   2. No',
        ' esc to cancel',
      ].join('\r\n'),
    );
    await vi.waitFor(() => expect(registry.countdown(id)).toBe(117_000));
    registry.stopCountdown(id);
    expect(pty.writes).toEqual(['\u001b[34~']);
    expect(registry.typedSince(id, before)).toBe(false);
    // Nothing but a flight that went back to work after the Allow is made to need the user.
    registry.allowNotTaken(id);
    expect(registry.info(id).status).toBe('starting');
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.promptOpen(id)).toBe(true);
    registry.allowNotTaken(id);
    expect(registry.info(id)).toMatchObject({
      status: 'needs-you',
      notice: 'Claude Code did not take your Allow. Answer in its tile',
    });
    registry.hook(id, { hook_event_name: 'PostToolBatch' });
    expect(registry.info(id).status).toBe('working');
  });

  it('follows the hooks a real background agent sent, in their order (#681, Claude Code 2.1.353)', () => {
    // Recorded from an interactive session: the agent's call is asked for 11 s after the main
    // agent's Stop, and its PermissionRequest carries agent_id and agent_type.
    const agent = { agent_id: 'ac1c0200192e7bc3e', agent_type: 'general-purpose' };
    const bash = { tool_name: 'Bash', tool_input: { command: 'echo agent-check' } };
    const started = (answer: Record<string, unknown>[]) => {
      const { registry } = setup();
      const id = registry.create(CWD).id;
      const events: Record<string, unknown>[] = [
        { hook_event_name: 'SessionStart' },
        { hook_event_name: 'UserPromptSubmit' },
        { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: {} },
        { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: {} },
        { hook_event_name: 'PostToolBatch' },
        { hook_event_name: 'SubagentStart', ...agent },
        {
          hook_event_name: 'Stop',
          background_tasks: [{ id: 't1', type: 'local_agent', status: 'running' }],
        },
        { hook_event_name: 'PreToolUse', ...bash, ...agent },
        { hook_event_name: 'PermissionRequest', ...bash, ...agent },
      ];
      for (const e of events) registry.hook(id, HookPayload.parse(e));
      const asked = { ...registry.info(id) };
      for (const e of answer) registry.hook(id, HookPayload.parse(e));
      return { asked, after: registry.info(id) };
    };
    // Allowed in the tile: the call runs, and the flight is back to its background work.
    const allowed = started([{ hook_event_name: 'PostToolUse', ...bash, ...agent }]);
    expect(allowed.asked).toMatchObject({
      status: 'needs-you',
      notice: 'The general-purpose agent needs your permission to use Bash',
    });
    expect(allowed.after.status).toBe('background');
    // Denied: its batch ends, then the agent stops and reports in a turn of its own.
    const denied = started([
      { hook_event_name: 'PostToolBatch', ...agent },
      { hook_event_name: 'SubagentStop', ...agent },
      { hook_event_name: 'UserPromptSubmit' },
      { hook_event_name: 'Stop', background_tasks: [] },
      // Another of Claude Code's own agents at the end, of no kind.
      { hook_event_name: 'SubagentStop', agent_id: 'a3bab3c2f754337b5' },
    ]);
    expect(denied.after.status).toBe('done');
  });

  it("goes back to the turn's end when a card answers a background agent's call (#681)", () => {
    const { registry } = setup();
    const id = registry.create(CWD).id;
    const ask = {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
      agent_id: 'bg-1',
    } as const;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, ask);
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(registry.info(id).status).toBe('needs-you');
    expect(registry.info(id).notice).toBe('A subagent needs your permission to use Bash');
    registry.permissionAnswered(id, ask);
    expect(registry.info(id).status).toBe('done');
  });

  it('types a queued prompt when a turn ends with no Stop, never into a waiting question (#416)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const pastes = () => pty.writes.filter((w) => w.startsWith('\u001b[200~'));
    const idle = { hook_event_name: 'Notification', notification_type: 'idle_prompt' } as const;
    const id = registry.create(CWD).id;
    // Queued while starting: typed once the flight is idle.
    registry.promptFlights([id], 'first', true);
    registry.hook(id, { hook_event_name: 'SessionStart' });
    expect(pastes()).toEqual(['\u001b[200~first\u001b[201~']);
    // A turn ended with Esc sends no Stop; a minute later it shows as done, and the prompt goes in.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.promptFlights([id], 'second', true);
    registry.hook(id, idle);
    expect(pastes().at(-1)).toBe('\u001b[200~second\u001b[201~');
    expect(registry.info(id).queued).toBeUndefined();
    // A question that has waited a minute stays needs-you (#573): nothing is typed into it, by the
    // queue or anyone else.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.promptFlights([id], 'third', true);
    const question = { tool_name: 'AskUserQuestion', tool_input: { questions: [] } };
    registry.hook(id, { hook_event_name: 'PreToolUse', ...question });
    registry.hook(id, idle);
    expect(registry.info(id).status).toBe('needs-you');
    expect(registry.promptFlights([id], 'fourth', false, true).sent).toEqual([]);
    expect(pastes()).toHaveLength(2);
    // Answered, the turn goes on working, and the queued prompt goes in when it ends.
    registry.hook(id, { hook_event_name: 'PostToolUse', ...question });
    expect(registry.info(id).status).toBe('working');
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(pastes().at(-1)).toBe('\u001b[200~third\u001b[201~');
    expect(registry.info(id).queued).toBeUndefined();
  });

  it('keeps a usage limit with its reset time, and types continue at the time asked (#363)', () => {
    const pty = new FakePty();
    let now = new Date(2026, 11, 11, 13, 0).getTime();
    const timers: { at: number; fn: () => void }[] = [];
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: () => now,
      later: (fn, ms) => timers.push({ at: now + ms, fn }),
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      error_details: '5-hour limit reached, resets 3pm',
    });
    const resetAt = new Date(2026, 11, 11, 15, 0).getTime();
    expect(registry.info(id).limit).toEqual({ resetAt });

    registry.continueAt(id, resetAt);
    expect(registry.info(id).continueAt).toBe(resetAt);
    const typed = () => pty.writes.filter((w) => w.includes('continue'));
    now = resetAt;
    for (const t of timers.splice(0)) t.fn();
    expect(typed()).toEqual(['\u001b[200~continue\u001b[201~']);
    expect(registry.info(id).continueAt).toBeUndefined();
  });

  it('types no continue after a prompt the user sent meanwhile, or a Cancel (#363)', () => {
    const pty = new FakePty();
    const timers: (() => void)[] = [];
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: (fn) => timers.push(fn),
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'rate_limit' });
    expect(registry.info(id).limit).toEqual({});
    registry.continueAt(id, Date.now() + 60_000);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).continueAt).toBeUndefined();
    expect(registry.info(id).limit).toBeUndefined();
    registry.hook(id, { hook_event_name: 'Stop' });
    registry.continueAt(id, Date.now() + 60_000);
    registry.cancelContinue(id);
    for (const t of timers.splice(0)) t();
    expect(pty.writes.some((w) => w.includes('continue'))).toBe(false);
  });

  it('is paused while a continue waits, and idle, not done, once it is dropped (#545)', () => {
    const pty = new FakePty();
    const timers: (() => void)[] = [];
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: (fn) => timers.push(fn),
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'rate_limit' });
    expect(registry.info(id).status).toBe('done');
    registry.continueAt(id, Date.now() + 60_000);
    expect(registry.info(id).status).toBe('paused');
    registry.cancelContinue(id);
    expect(registry.info(id).status).toBe('idle');

    // Scheduled again, and typed at its time: idle on the way, never done (no done toast).
    registry.continueAt(id, Date.now() + 60_000);
    const sub = collector();
    registry.subscribeFlights(sub);
    for (const t of timers.splice(0)) t();
    expect(pty.writes.filter((w) => w.includes('continue'))).toHaveLength(1);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).status).toBe('working');
    expect(JSON.stringify(sub.msgs)).not.toContain('"status":"done"');
    expect(JSON.stringify(sub.msgs)).toContain('"status":"idle"');
  });

  it("drops its own continue when Claude Code's auto-resume fires (#545)", () => {
    const pty = new FakePty();
    const timers: (() => void)[] = [];
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: (fn) => timers.push(fn),
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    // Scheduled while the turn still runs: paused once it ends on the limit.
    registry.continueAt(id, Date.now() + 60_000);
    expect(registry.info(id).status).toBe('working');
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'rate_limit' });
    expect(registry.info(id).status).toBe('paused');
    registry.hook(id, {
      hook_event_name: 'Notification',
      notification_type: 'quota_auto_resume_fired',
    });
    expect(registry.info(id).continueAt).toBeUndefined();
    expect(registry.info(id).status).toBe('idle');
    for (const t of timers.splice(0)) t();
    expect(pty.writes.some((w) => w.includes('continue'))).toBe(false);
  });

  it('drops a queued prompt on a turn that ends on an API error, or on Cancel (#344)', () => {
    const pty = new FakePty();
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: Date.now,
      later: () => {},
      noSessionStart: false,
      soon: (fn) => fn(),
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.promptFlights([id], 'continue', true);
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'rate_limit' });
    expect(registry.info(id).queued).toBeUndefined();
    expect(pty.writes.some((w) => w.includes('continue'))).toBe(false);

    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.promptFlights([id], 'later', true);
    registry.cancelQueued(id);
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(pty.writes.some((w) => w.includes('later'))).toBe(false);
  });

  it('skips a flight whose last prompt is still in flight, until its hook or a timeout', () => {
    const pty = new FakePty();
    let now = 1000;
    const registry = new FlightRegistry(() => pty, {
      isDirectory: () => true,
      now: () => now,
      later: () => {},
    });
    const id = registry.create(CWD).id;
    registry.hook(id, { hook_event_name: 'SessionStart' });
    const pastes = () => pty.writes.filter((w) => w.startsWith('[200~')).length;

    expect(registry.promptFlights([id], 'one').sent).toEqual([id]);
    now += PROMPT_ENTER_DELAY_MS;
    expect(registry.promptFlights([id], 'two')).toEqual({
      sent: [],
      skipped: [{ id, status: 'working' }],
    });
    expect(pastes()).toBe(1);

    // The hook never arrived: the flight is not blocked for good.
    now += PROMPT_IN_FLIGHT_MS;
    expect(registry.promptFlights([id], 'three').sent).toEqual([id]);
    expect(pastes()).toBe(2);

    // The hook confirms the prompt, so the next one waits only for the status.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    registry.hook(id, { hook_event_name: 'Stop' });
    expect(registry.promptFlights([id], 'four').sent).toEqual([id]);
    expect(pastes()).toBe(3);
  });

  it('promptPaste keeps newlines and tabs and drops other control characters', () => {
    expect(promptPaste('a\tb\u0007c\u0003')).toBe('\u001b[200~a\tbc\u001b[201~');
  });
});

describe("a flight's issue", () => {
  const worktree = (branch: string) => ({
    repo: path.join(os.tmpdir(), 'Jane Doe', 'api'),
    path: path.join(os.tmpdir(), 'Jane Doe', 'api-wt', branch),
    branch,
  });

  it('is the one it was started on, or its issue branch', () => {
    const { registry } = setup();
    expect(registry.create(CWD, { issue: 5 }).issue).toBe(5);
    const wt = worktree('issue-7');
    expect(registry.create(wt.path, { worktree: wt }).issue).toBe(7);
    expect(registry.create(CWD).issue).toBeUndefined();
  });

  it('is replaced when the flight moves to another, and the list is pushed', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD, { issue: 5 });
    const sub = collector();
    registry.subscribeFlights(sub);
    registry.setIssue(id, 9);
    expect(registry.info(id).issue).toBe(9);
    expect(sub.msgs.at(-1)).toMatchObject({ type: 'flight', flight: { id, issue: 9 } });
    registry.setIssue(id, null);
    expect(registry.info(id).issue).toBeUndefined();
  });

  it('is held by one running flight per repo, across its worktrees', async () => {
    const { registry, ptys } = setup();
    const a = worktree('issue-3');
    const first = registry.create(a.path, { worktree: a });
    const repo = a.repo;
    // No folder is in a repo here: each is its own.
    const none = async () => null;
    expect((await registry.issueHolder(repo, 3, none))?.id).toBe(first.id);
    expect(await registry.issueHolder(repo, 3, none, first.id)).toBeNull();
    expect(await registry.issueHolder(repo, 4, none)).toBeNull();
    expect(await registry.issueHolder(CWD, 3, none)).toBeNull();
    ptys[0]?.emitExit(0);
    await vi.waitFor(async () => expect(await registry.issueHolder(repo, 3, none)).toBeNull());
  });

  it('is found from any folder of the repo, and a worktree flight is in its repo (#529)', async () => {
    const { registry } = setup();
    const a = worktree('issue-3');
    registry.create(a.path, { worktree: a });
    const pkg = path.join(a.repo, 'packages', 'web');
    const plain = registry.create(pkg, { issue: 7 });
    // The git root of a folder in the repo is the repo; the worktree's own folder is its own root.
    const rootOf = async (dir: string) =>
      dir.toLowerCase().startsWith(a.repo.toLowerCase()) ? a.repo : null;
    expect((await registry.issueHolder(pkg, 3, rootOf))?.worktree?.branch).toBe('issue-3');
    expect((await registry.issueHolder(a.repo, 7, rootOf))?.id).toBe(plain.id);
    expect(await registry.issueHolder(CWD, 7, rootOf)).toBeNull();
    // A root that cannot be read leaves the folder as its own repo.
    const broken = async () => {
      throw new Error('git is gone');
    };
    expect(await registry.issueHolder(pkg, 7, broken)).not.toBeNull();
    expect(await registry.issueHolder(a.repo, 7, broken)).toBeNull();
  });
});

describe("what a turn's hooks leave on a flight (#360)", () => {
  // The facts the list view shows about the last turn, as hook() leaves them after each event.
  const facts = (info: FlightInfo) =>
    Object.fromEntries(
      (['summary', 'reply', 'turnError', 'limit', 'signedOut'] as const)
        .filter((k) => info[k] !== undefined)
        .map((k) => [k, info[k]]),
    );
  type Step = [Partial<HookPayload>, Record<string, unknown>];

  it('for a flight: what the turn said, and why it ended on an error', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD);
    const steps: Step[] = [
      [{ hook_event_name: 'UserPromptSubmit' }, {}],
      [{ hook_event_name: 'Stop', last_assistant_message: '\n Done.\nMore' }, { summary: 'Done.' }],
      [{ hook_event_name: 'PreToolUse', tool_name: 'Read' }, { summary: 'Done.' }],
      [
        { hook_event_name: 'StopFailure', error: 'rate_limit', error_details: 'try later' },
        { turnError: 'Usage limit reached: try later', limit: {} },
      ],
      [
        { hook_event_name: 'PostToolUse', tool_name: 'Read' },
        { turnError: 'Usage limit reached: try later', limit: {} },
      ],
      [
        { hook_event_name: 'StopFailure', error: 'authentication_failed' },
        { turnError: 'Claude Code is not signed in', signedOut: true },
      ],
      [
        { hook_event_name: 'PreToolUse', tool_name: 'Bash' },
        { turnError: 'Claude Code is not signed in', signedOut: true },
      ],
      [{ hook_event_name: 'Stop', last_assistant_message: 'All good' }, { summary: 'All good' }],
      [{ hook_event_name: 'UserPromptSubmit' }, {}],
    ];
    for (const [payload, expected] of steps) {
      registry.hook(id, { session_id: 's', ...payload } as HookPayload);
      expect(facts(registry.info(id)), JSON.stringify(payload)).toEqual(expected);
    }
  });

  it('for the Assistant: its whole reply too, until the next prompt', () => {
    const { registry } = setup();
    const { id } = registry.create(CWD, { role: 'assistant', name: 'Assistant' });
    const steps: Step[] = [
      [{ hook_event_name: 'UserPromptSubmit' }, {}],
      [
        { hook_event_name: 'Stop', last_assistant_message: 'Two flights.\n\n- api' },
        { summary: 'Two flights.', reply: 'Two flights.\n\n- api' },
      ],
      [
        { hook_event_name: 'PreToolUse', tool_name: 'Read' },
        { summary: 'Two flights.', reply: 'Two flights.\n\n- api' },
      ],
      [
        { hook_event_name: 'StopFailure', error: 'server_error' },
        { turnError: 'The API had a server error' },
      ],
      [{ hook_event_name: 'UserPromptSubmit' }, {}],
    ];
    for (const [payload, expected] of steps) {
      registry.hook(id, { session_id: 's', ...payload } as HookPayload);
      expect(facts(registry.info(id)), JSON.stringify(payload)).toEqual(expected);
    }
  });
});

describe('assignChanged', () => {
  it('sets and deletes keys, and says whether anything changed', () => {
    const info = { summary: 'a', limit: { resetAt: 5 } } as unknown as FlightInfo;
    expect(assignChanged(info, { summary: 'a', limit: { resetAt: 5 } })).toBe(false);
    expect(assignChanged(info, { summary: undefined, turnError: 'x' })).toBe(true);
    expect(info).toEqual({ limit: { resetAt: 5 }, turnError: 'x' });
    expect(info).not.toHaveProperty('summary');
    expect(assignChanged(info, { limit: {} })).toBe(true);
    expect(info.limit).toEqual({});
  });
});
