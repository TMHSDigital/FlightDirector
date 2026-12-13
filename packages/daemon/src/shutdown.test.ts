import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlightRegistry, type PtyLike } from './flights.js';
import { ResumeLog, resumableRecords } from './resume.js';
import { shutdownDaemon, stoppedLine, wireStop } from './shutdown.js';

const SESSION = 'deadbeef-0000-4000-8000-000000000001';

/** Exits (code 1, as a killed ConPTY does) when killed. */
function killablePty(): PtyLike {
  let onExit: ((e: { exitCode: number }) => void) | undefined;
  return {
    pid: 1,
    onData: () => ({ dispose: () => {} }),
    onExit: (fn) => {
      onExit = fn;
      return { dispose: () => {} };
    },
    write: () => {},
    resize: () => {},
    kill: () => onExit?.({ exitCode: 1 }),
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd shutdown '));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('shutdownDaemon', () => {
  it('leaves a flight with a conversation resumable after Quit', async () => {
    const file = path.join(dir, 'flights.json');
    const resume = await ResumeLog.open(file);
    const registry = new FlightRegistry(killablePty, { isDirectory: () => true });
    // As main.ts wires it: every change rewrites flights.json.
    registry.onChange(() => {
      resume.saveLive(resumableRecords(registry.list(), Date.now())).catch(() => {});
    });
    const { id } = registry.create(path.join(dir, 'my repo'));
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
    await resume.settled();

    let closed = false;
    await shutdownDaemon(resume, registry, { close: () => (closed = true) } as never);

    expect(closed).toBe(true);
    const saved = JSON.parse(await readFile(file, 'utf8')) as { id: string; sessionId: string }[];
    expect(saved).toMatchObject([{ id, sessionId: SESSION }]);
  });

  it('stops recording before it stops the flights', () => {
    // A killed PTY's exit can arrive at any time after kill; it must find flights.json frozen.
    const calls: string[] = [];
    void shutdownDaemon(
      { freeze: () => calls.push('freeze'), settled: async () => {} },
      { shutdown: () => calls.push('shutdown') },
      { close: () => calls.push('close') } as never,
    );
    expect(calls).toEqual(['freeze', 'shutdown', 'close']);
  });

  it('waits for pending store writes before it resolves, but not forever', async () => {
    const resume = { freeze: () => {}, settled: async () => {} };
    const registry = { shutdown: () => {} };
    const server = { close: () => {} } as never;
    let written = false;
    const slow = {
      settled: () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            written = true;
            resolve();
          }, 30),
        ),
    };
    expect(await shutdownDaemon(resume, registry, server, [slow], 1000)).toEqual([]);
    expect(written).toBe(true);

    const stuck = { name: 'missions.json', settled: () => new Promise<void>(() => {}) };
    const started = Date.now();
    // What was still writing is named, for the stop's line in daemon.log (#468).
    expect(await shutdownDaemon(resume, registry, server, [slow, stuck], 50)).toEqual([
      'missions.json',
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('says in its last line why it stopped, how long it took, and what was cut off (#468)', () => {
    expect(stoppedLine('the app closed its connection', 120, [])).toBe(
      'daemon: stopped (the app closed its connection) in 120ms\n',
    );
    expect(stoppedLine('SIGTERM', 1001, ['missions.json', 'recent.json'])).toBe(
      'daemon: stopped (SIGTERM) in 1001ms; still writing when it exited: missions.json, recent.json\n',
    );
  });
});

describe('wireStop (#322)', () => {
  const fakeProcess = (tty = false) => {
    const proc = new EventEmitter() as EventEmitter & {
      stdin: EventEmitter & { isTTY?: boolean; resume(): void };
    };
    proc.stdin = Object.assign(new EventEmitter(), { isTTY: tty, resume: () => {} });
    return proc;
  };

  it('stops once, then exits, however many ways it is asked', async () => {
    const proc = fakeProcess();
    const whys: string[] = [];
    let exits = 0;
    let finish!: () => void;
    wireStop(
      proc,
      (why) =>
        new Promise<void>((resolve) => {
          whys.push(why);
          finish = resolve;
        }),
      () => exits++,
    );
    proc.stdin.emit('end');
    proc.emit('SIGINT');
    proc.emit('SIGTERM');
    proc.stdin.emit('end');
    // Once, told why (#468).
    expect(whys).toEqual(['the app closed its connection']);
    expect(exits).toBe(0); // only once the stores are written
    finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(exits).toBe(1);
  });

  it('exits even when stopping fails, logs why, and does not watch a terminal stdin', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const proc = fakeProcess(true);
      let exits = 0;
      const failure = new Error('disk full');
      wireStop(
        proc,
        async () => Promise.reject(failure),
        () => exits++,
      );
      proc.stdin.emit('end');
      expect(exits).toBe(0);
      proc.emit('SIGTERM');
      await new Promise((r) => setTimeout(r, 0));
      expect(exits).toBe(1);
      expect(logged).toHaveBeenCalledExactlyOnceWith('daemon: stopping failed:', failure);
    } finally {
      logged.mockRestore();
    }
  });
});
