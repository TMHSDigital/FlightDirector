import { execFile } from 'node:child_process';
import path from 'node:path';
import type { PtyLike } from './flights.js';
import { loopTime } from './stall-watch.js';

/**
 * Ending a flight's whole process tree on Windows (#552).
 *
 * node-pty's ConPTY kill closes the pseudoconsole and kills only what is still attached to it:
 * Claude Code's background shells (started detached), their children, and GUI programs they open
 * are on no console and kept running with no owner. So before the PTY is torn down, the daemon
 * runs Windows' own `taskkill /PID <pid> /T /F` on the flight's root process: one fixed program,
 * by full path, with an argument array and no shell. It walks the tree by parent process id, so it
 * finds a detached shell and everything under it while the flight's root is still alive.
 *
 * A pid is only ever passed while node-pty has not reported the process's exit: node-pty holds a
 * handle to the process until then, so Windows cannot have given the pid to another program.
 */

/** Windows' own taskkill, never one found on PATH or in the flight's folder. */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.win32.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'taskkill.exe');
}

/** The fixed arguments: this process and every descendant, forcibly. */
export function taskkillArgs(pid: number): string[] {
  return ['/PID', String(pid), '/T', '/F'];
}

export interface TreeKillResult {
  /** taskkill ended the whole tree (exit status 0). */
  ok: boolean;
  /** How many processes it reports ending, the root included: one line each. */
  ended: number;
  /** What went wrong, for the log, when not ok: each failure taskkill names, with its reason. */
  detail: string;
  /** The processes taskkill names as not ended, by pid (#662). */
  missed?: number[];
}

/**
 * The pids taskkill names as not ended (#662): the first number of each line of its errors. Its
 * text is localized, so only the numbers are read; a reason line has none.
 */
export function missedPids(stderr: string): number[] {
  const pids: number[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const first = /\d+/.exec(line);
    if (first) pids.push(Number(first[0]));
  }
  return pids;
}

/** taskkill's errors on one line, each with its reason, cut to a log line's length. */
export function taskkillSaid(stderr: string): string {
  const said = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');
  return said.length > 400 ? `${said.slice(0, 400)}...` : said;
}

/** How many processes taskkill reports ending: one line of its output each (it is localized). */
export function countEnded(stdout: string): number {
  return stdout.split(/\r?\n/).filter((line) => line.trim() !== '').length;
}

/**
 * Runs taskkill on `pid`'s tree off the event loop: mission cleanup and Quit stop several flights
 * at once, and a blocking wait for each would stall every hook meanwhile (#549). Quit waits for
 * the ones still running through `treeKills`.
 */
export function runTaskkill(pid: number): Promise<TreeKillResult> {
  return new Promise((resolve) => {
    // Starting a process is synchronous: timed for a stall line (#568).
    loopTime.time('start taskkill', () =>
      execFile(
        taskkillPath(),
        taskkillArgs(pid),
        { shell: false, windowsHide: true, encoding: 'utf8', timeout: 10_000 },
        (err, stdout, stderr) => {
          const ended = countEnded(stdout ?? '');
          if (!err) return resolve({ ok: true, ended, detail: '' });
          const code = (err as { code?: unknown }).code;
          const said = taskkillSaid(stderr ?? '');
          const detail =
            typeof code === 'number' ? `status ${code}${said ? `: ${said}` : ''}` : err.message;
          resolve({ ok: false, ended, detail, missed: missedPids(stderr ?? '') });
        },
      ),
    );
  });
}

const running = new Set<Promise<void>>();

/** The taskkills still running, for Quit to wait on with the stores' writes. */
export const treeKills = {
  name: 'taskkill',
  settled: async (): Promise<void> => {
    await Promise.all([...running]);
  },
};

/** How long to wait for the exit after taskkill before closing the PTY anyway. */
export const TREE_KILL_FALLBACK_MS = 5000;

export interface TreeKillOptions {
  /** Names the flight in daemon.log. */
  label: string;
  /** For tests. */
  platform?: NodeJS.Platform;
  run?: (pid: number) => Promise<TreeKillResult>;
  fallbackMs?: number;
  /** A failure, as an error in daemon.log (and Settings, Logs). */
  log?: (line: string) => void;
  /** A tree ended as it should: an ordinary line, never counted as an error. */
  info?: (line: string) => void;
  /** Whether a process taskkill missed is still running. */
  alive?: (pid: number) => boolean;
}

/** Whether a process runs: one that refuses us (EPERM) runs too. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Makes `child.kill()` end the flight's whole process tree on Windows. When taskkill ends it, the
 * PTY is not killed as well: the root's exit takes node-pty through its ordinary exit and
 * cleanup, as when a flight ends by itself, and no ConPTY kill runs alongside that exit (#551).
 * node-pty's own kill is the fallback: when taskkill fails, or no exit arrives in `fallbackMs`.
 * Elsewhere `child` is returned as it is.
 */
export function withTreeKill<T extends PtyLike>(child: T, options: TreeKillOptions): T {
  const {
    label,
    platform = process.platform,
    run = runTaskkill,
    fallbackMs = TREE_KILL_FALLBACK_MS,
    log = (line) => console.error(line),
    info = (line) => console.log(line),
    alive = processAlive,
  } = options;
  if (platform !== 'win32') return child;
  const ptyKill = child.kill.bind(child);
  let exited = false;
  let treeKilled = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  child.onExit(() => {
    exited = true;
    clearTimeout(fallback);
  });
  child.kill = (signal?: string) => {
    // Gone already: node-pty's own kill decides.
    if (exited) return ptyKill(signal);
    // taskkill has run and the exit is on its way, or the fallback will close the terminal.
    if (treeKilled) return;
    // Marked at once: a second stop while taskkill runs starts nothing more.
    treeKilled = true;
    const done = run(child.pid)
      .then((result) => {
        // A child taskkill missed because it had already exited is gone either way: the tree is
        // ended, and that is no error (#662). The root, or a child still running, is.
        const missed = result.missed ?? [];
        const harmless =
          !result.ok && missed.length > 0 && !missed.includes(child.pid) && !missed.some(alive);
        if (!result.ok && !harmless) {
          log(
            `daemon: taskkill could not end ${label}'s process tree (${result.detail}); ended ${result.ended}, closing its terminal instead`,
          );
          if (!exited) ptyKill(signal);
          return;
        }
        const others = Math.max(0, result.ended - 1);
        const gone = harmless
          ? `; ${missed.length} more had already exited (${result.detail})`
          : '';
        // A stop that worked is routine: as an error it showed as one in Settings, Logs.
        info(
          `daemon: ended ${label}'s process tree: ${result.ended} process${result.ended === 1 ? '' : 'es'} (${others} started by it)${gone}`,
        );
        if (exited) return;
        fallback = setTimeout(() => {
          if (exited) return;
          try {
            ptyKill();
          } catch (err) {
            log(`daemon: could not close ${label}'s terminal after taskkill: ${String(err)}`);
          }
        }, fallbackMs);
        fallback.unref?.();
      })
      .catch((err: unknown) => log(`daemon: taskkill failed for ${label}: ${String(err)}`))
      .finally(() => running.delete(done));
    running.add(done);
  };
  return child;
}
