import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pty from 'node-pty';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PtyLike } from './flights.js';
import {
  countEnded,
  missedPids,
  type TreeKillResult,
  taskkillArgs,
  taskkillPath,
  taskkillSaid,
  treeKills,
  withTreeKill,
} from './tree-kill.js';

/** A fake PTY: counts node-pty kills and lets the test end the process. */
function fakePty(pid = 4242) {
  const exits: (() => void)[] = [];
  const kill = vi.fn();
  const child = {
    pid,
    onData: () => ({ dispose: () => {} }),
    onExit: (fn: () => void) => {
      exits.push(fn);
      return { dispose: () => {} };
    },
    write: () => {},
    resize: () => {},
    kill,
  } as unknown as PtyLike;
  const exit = () => {
    for (const fn of exits) fn();
  };
  return { child, ptyKill: kill, exit };
}

const ended = async (n: number): Promise<TreeKillResult> => ({ ok: true, ended: n, detail: '' });

describe('taskkill', () => {
  it("is Windows' own, by full path, with fixed arguments", () => {
    expect(taskkillPath({ SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\taskkill.exe');
    expect(taskkillPath({ SystemRoot: 'D:\\Win dows' })).toBe(
      'D:\\Win dows\\System32\\taskkill.exe',
    );
    expect(taskkillArgs(1234)).toEqual(['/PID', '1234', '/T', '/F']);
  });

  it('counts one ended process per line it prints', () => {
    expect(countEnded('')).toBe(0);
    expect(
      countEnded(
        'SUCCESS: The process with PID 12 (child process of PID 10) has been terminated.\r\n' +
          'SUCCESS: The process with PID 10 (child process of PID 4) has been terminated.\r\n',
      ),
    ).toBe(2);
  });
});

describe('withTreeKill', () => {
  it('leaves the PTY as it is off Windows', () => {
    const { child, ptyKill } = fakePty();
    const run = vi.fn();
    withTreeKill(child, { label: 'flight f-1', platform: 'linux', run }).kill();
    expect(run).not.toHaveBeenCalled();
    expect(ptyKill).toHaveBeenCalledTimes(1);
  });

  it("ends the root's tree and lets the exit close the terminal, with no ConPTY kill beside it", async () => {
    vi.useFakeTimers();
    try {
      const { child, ptyKill, exit } = fakePty(4242);
      const run = vi.fn(() => ended(4));
      const log = vi.fn();
      const info = vi.fn();
      const wrapped = withTreeKill(child, {
        label: 'flight f-1',
        platform: 'win32',
        run,
        log,
        info,
      });
      wrapped.kill();
      expect(run).toHaveBeenCalledWith(4242);
      await treeKills.settled();
      expect(ptyKill).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith(
        "daemon: ended flight f-1's process tree: 4 processes (3 started by it)",
      );
      // Routine, so not an error (it showed as one in Settings, Logs).
      expect(log).not.toHaveBeenCalled();
      // A second stop while the exit is on its way runs nothing more.
      wrapped.kill();
      expect(run).toHaveBeenCalledTimes(1);
      exit();
      vi.advanceTimersByTime(60_000);
      expect(ptyKill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the terminal itself when no exit follows taskkill', async () => {
    vi.useFakeTimers();
    try {
      const { child, ptyKill } = fakePty();
      withTreeKill(child, {
        label: 'flight f-1',
        platform: 'win32',
        run: () => ended(1),
        fallbackMs: 5000,
        log: () => {},
      }).kill();
      await treeKills.settled();
      vi.advanceTimersByTime(4999);
      expect(ptyKill).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(ptyKill).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to node-pty's kill when taskkill fails, and says so", async () => {
    const { child, ptyKill } = fakePty();
    const log = vi.fn();
    withTreeKill(child, {
      label: 'flight f-1',
      platform: 'win32',
      run: async () => ({ ok: false, ended: 0, detail: 'status 128' }),
      log,
    }).kill();
    await treeKills.settled();
    expect(ptyKill).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain('status 128');
  });

  describe('a partial result (#662)', () => {
    const stderr =
      'ERROR: The process with PID 48516 (child process of PID 36788) could not be terminated.\r\n' +
      'Reason: There is no running instance of the task.\r\n';
    const partial = async (): Promise<TreeKillResult> => ({
      ok: false,
      ended: 24,
      detail: `status 128: ${taskkillSaid(stderr)}`,
      missed: missedPids(stderr),
    });

    it('reads the missed pids and keeps the reason', () => {
      expect(missedPids(stderr)).toEqual([48516]);
      expect(taskkillSaid(stderr)).toBe(
        'ERROR: The process with PID 48516 (child process of PID 36788) could not be terminated. Reason: There is no running instance of the task.',
      );
    });

    it('is routine when only children that had exited were missed', async () => {
      const { child, ptyKill } = fakePty(36788);
      const log = vi.fn();
      const info = vi.fn();
      withTreeKill(child, {
        label: 'flight f-1',
        platform: 'win32',
        run: partial,
        alive: () => false,
        log,
        info,
      }).kill();
      await treeKills.settled();
      expect(log).not.toHaveBeenCalled();
      expect(info.mock.calls[0]?.[0]).toBe(
        "daemon: ended flight f-1's process tree: 24 processes (23 started by it); 1 more had already exited (status 128: ERROR: The process with PID 48516 (child process of PID 36788) could not be terminated. Reason: There is no running instance of the task.)",
      );
      // The exit closes the terminal, as after a tree ended whole.
      expect(ptyKill).not.toHaveBeenCalled();
    });

    it('is still an error when a missed child runs on, or the root was missed', async () => {
      for (const [pid, alive] of [
        [36788, true],
        [48516, false],
      ] as const) {
        const { child, ptyKill } = fakePty(pid);
        const log = vi.fn();
        withTreeKill(child, {
          label: 'flight f-1',
          platform: 'win32',
          run: partial,
          alive: () => alive,
          log,
          info: () => {},
        }).kill();
        await treeKills.settled();
        expect(log.mock.calls[0]?.[0]).toContain('Reason: There is no running instance');
        expect(ptyKill).toHaveBeenCalledTimes(1);
      }
    });
  });

  it('never passes the pid of a process that has exited', () => {
    const { child, ptyKill, exit } = fakePty();
    const run = vi.fn(() => ended(1));
    const wrapped = withTreeKill(child, { label: 'flight f-1', platform: 'win32', run });
    exit();
    wrapped.kill();
    expect(run).not.toHaveBeenCalled();
    expect(ptyKill).toHaveBeenCalledTimes(1);
  });
});

/** Whether a process is still running. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// The real thing, as in #552: a flight-like process in a real ConPTY starts a detached background
// loop that keeps launching detached children, the way Claude Code's background shells do. None of
// them is on the PTY's console, so node-pty's kill alone leaves them all running.
describe.runIf(process.platform === 'win32')('stopping a real flight-like process tree', () => {
  let dir: string | undefined;
  let recorded: number[] = [];
  afterEach(() => {
    // Never leave a process behind, even when the test fails.
    for (const pid of recorded) {
      try {
        process.kill(pid);
      } catch {}
    }
    recorded = [];
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('ends the background loop and every child it started', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'fd tree kill '));
    const pids = path.join(dir, 'pids.txt');
    const root = path.join(dir, 'flight.cjs');
    const loop = path.join(dir, 'loop.cjs');
    writeFileSync(pids, '');
    writeFileSync(
      root,
      `const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [, , loop, out] = process.argv;
fs.appendFileSync(out, 'root ' + process.pid + '\\n');
spawn(process.execPath, [loop, out], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
setInterval(() => {}, 1000);
`,
    );
    writeFileSync(
      loop,
      `const { spawn } = require('node:child_process');
const fs = require('node:fs');
const out = process.argv[2];
fs.appendFileSync(out, 'loop ' + process.pid + '\\n');
const next = () => {
  const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], { detached: true, stdio: 'ignore', windowsHide: true });
  fs.appendFileSync(out, 'child ' + c.pid + '\\n');
  c.on('exit', next);
};
next();
`,
    );
    const read = () =>
      readFileSync(pids, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [kind, pid] = line.split(' ');
          return { kind, pid: Number(pid) };
        });
    const child = pty.spawn(process.execPath, [root, loop, pids], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: dir,
    });
    const exited = new Promise<void>((resolve) => child.onExit(() => resolve()));
    const log = vi.fn();
    const flight = withTreeKill(child, { label: 'flight test', info: log });

    const deadline = Date.now() + 15_000;
    while (!['root', 'loop', 'child'].every((k) => read().some((r) => r.kind === k))) {
      if (Date.now() > deadline)
        throw new Error(`the tree did not start: ${JSON.stringify(read())}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    recorded = read().map((r) => r.pid);
    expect(recorded.every(alive)).toBe(true);

    flight.kill();
    await exited;
    // A child the loop started just as taskkill took its snapshot of the tree can outlive the tree
    // by its own two seconds, and then it is gone (#661). An escaped loop never is: it starts a
    // child every two seconds, so waiting past that tells the two apart.
    const end = Date.now() + 6000;
    do {
      await new Promise((r) => setTimeout(r, 250));
      recorded = read().map((r) => r.pid);
    } while (recorded.some(alive) && Date.now() < end);
    expect(recorded.filter(alive)).toEqual([]);
    expect(log.mock.calls[0]?.[0]).toMatch(/ended flight test's process tree: \d+ processes/);
  }, 30_000);
});
