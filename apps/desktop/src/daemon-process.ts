import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { type DaemonConnection, DaemonReady, FlightList, PhoneState } from '@fd/shared';
import { app } from 'electron';
import type { DaemonLog } from './daemon-log.js';
import { uiDir } from './ui-dir.js';

export interface DaemonProcess {
  child: ChildProcessByStdio<Writable, Readable, Readable>;
  ready: DaemonReady;
}

/** How long Quit waits for the daemon to stop its flights and save before ending it (#617). */
export const DAEMON_STOP_WAIT_MS = 5000;

/** The parts of the daemon's process Quit uses. */
export interface StoppableChild {
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  stdin: { end(): unknown };
  kill(): boolean;
  once(event: 'exit', listener: () => void): unknown;
}

/**
 * Quit: close the daemon's stdin, which makes it stop every flight, save, and exit; wait for that
 * up to `waitMs`, then end the daemon itself if it has not (a stuck event loop would otherwise
 * keep it running with no window, and the next start would run a second one, #617). Resolves to
 * whether it had to be ended.
 */
export async function stopDaemon(
  child: StoppableChild,
  waitMs = DAEMON_STOP_WAIT_MS,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return false;
  const exited = new Promise<'exited'>((resolve) => child.once('exit', () => resolve('exited')));
  child.stdin.end();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), waitMs);
  });
  const how = await Promise.race([exited, late]);
  clearTimeout(timer);
  if (how === 'exited') return false;
  child.kill();
  return true;
}

/**
 * Start the daemon with Electron's own Node runtime, so node-pty loads against the same binary
 * in development and in a packaged app. Resolves with the ready line it prints on stdout. Its
 * stderr goes to `log`, and in development to this process's stderr as well.
 */
export function startDaemon(
  log: DaemonLog,
  /**
   * Every line the daemon prints on stdout after its ready line: its requests to this process
   * (window control for the Assistant). `answer` writes one line back on its stdin.
   */
  onRequest?: (line: string, answer: (line: string) => void) => void,
  /**
   * How the daemon before this one ended, when this start is a restart after it stopped
   * unexpectedly: the new one puts it in its diagnostics report (#470).
   */
  previousRun?: string,
): Promise<DaemonProcess> {
  const entry = fileURLToPath(import.meta.resolve('@fd/daemon/main'));
  // Only this app's own restart says how a run before ended: never one inherited from a
  // FlightDirector this one was started inside.
  const { FD_PREVIOUS_RUN: _run, FD_USER_THREADPOOL_SIZE: _pool, ...inherited } = process.env;
  const userPool = process.env.UV_THREADPOOL_SIZE;
  // No program can open Node's debugger on it, which could do all the daemon can (#691).
  const child = spawn(process.execPath, ['--disable-sigusr1', entry], {
    env: {
      ...inherited,
      ELECTRON_RUN_AS_NODE: '1',
      // Every file operation of the daemon shares this pool, and a check of a folder on a dead
      // network share holds one of its threads until Windows gives up: four (Node's default) are
      // soon all taken, and every flight's file work waits (#584).
      UV_THREADPOOL_SIZE: '32',
      // Flights get the user's own instead, or none (flight-env.ts, #717).
      ...(userPool ? { FD_USER_THREADPOOL_SIZE: userPool } : {}),
      // Programs it starts by bare name (git, gh) come from PATH, not from a repo's folder.
      NoDefaultCurrentDirectoryInExePath: '1',
      FD_DATA_DIR: app.getPath('userData'),
      // For the diagnostics report: the daemon has no version of its own.
      FD_APP_VERSION: app.getVersion(),
      // The built UI, which the daemon's phone listener serves as the phone page.
      FD_UI_DIR: uiDir(),
      ...(previousRun ? { FD_PREVIOUS_RUN: previousRun.slice(0, 2000) } : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  log.start(undefined, `FlightDirector ${app.getVersion()}, pid ${child.pid ?? 'none'}`);
  // Decoded as one stream, so a character split between two reads is not two replacement
  // characters in daemon.log and the crash dialog (#616).
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    log.write(chunk);
    if (!app.isPackaged) process.stderr.write(chunk);
  });
  // A process that cannot be started emits 'error' and no 'exit'; keep that in the log too.
  child.on('error', (err) => log.write(`daemon process error: ${String(err)}\n`));
  // An answer on its way to a daemon that has just died must not take Electron main with it.
  child.stdin.on('error', (err) => log.write(`daemon stdin error: ${String(err)}\n`));
  const answer = (line: string) => {
    // A daemon that has gone takes no answer; that is not an error worth more than its log.
    if (child.stdin.writable) child.stdin.write(`${line}\n`);
  };
  return daemonReady(
    child,
    () => log.tail(8),
    undefined,
    onRequest ? (line) => onRequest(line, answer) : undefined,
  ).then((ready) => ({ child, ready }));
}

/** The parts of the daemon's child process that waiting for its ready line needs. */
export interface ReadyChild {
  stdout: Readable;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  kill(): unknown;
}

/** How long a starting daemon gets to print its ready line. */
export const READY_TIMEOUT_MS = 20_000;

/**
 * The ready line a starting daemon prints on stdout. Rejects if the line is invalid, if the
 * process exits or cannot be started, or if no line comes within `timeoutMs`: then the daemon is
 * killed (it would otherwise run on with nothing watching it) and the error carries `tail()`, the
 * end of its log, so a hung start says why instead of leaving the app with no window.
 */
export function daemonReady(
  child: ReadyChild,
  tail: () => string,
  timeoutMs = READY_TIMEOUT_MS,
  /** Called with each line after the ready line. */
  onLine?: (line: string) => void,
): Promise<DaemonReady> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      const seconds = Math.round(timeoutMs / 1000);
      reject(
        new Error(
          `daemon was not ready after ${seconds} seconds. Last lines of its log:\n${tail()}`,
        ),
      );
    }, timeoutMs);
    const fail = (err: Error) => {
      clearTimeout(timer);
      reject(err);
    };
    const lines = createInterface({ input: child.stdout });
    lines.once('line', (line) => {
      clearTimeout(timer);
      if (onLine) lines.on('line', onLine);
      // The line holds the run's token, so neither it nor the cause goes into the error, which
      // reaches daemon.log and an error box: only its length and what was wrong with it (#619).
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch {
        child.kill();
        reject(new Error(`daemon sent a ready line that is not JSON (${line.length} characters)`));
        return;
      }
      const ready = DaemonReady.safeParse(json);
      if (ready.success) {
        resolve(ready.data);
        return;
      }
      child.kill();
      const fields = [...new Set(ready.error.issues.map((i) => i.path.join('.') || '(top)'))];
      reject(
        new Error(
          `daemon sent an invalid ready line (${line.length} characters; fields at fault: ${fields.join(', ')})`,
        ),
      );
    });
    child.once('exit', (code) => fail(new Error(`daemon exited before ready (code ${code})`)));
    // Without an 'error' listener a process that cannot be started would be an uncaught exception
    // in Electron main.
    child.on('error', (err) =>
      fail(new Error(`daemon could not be started: ${String(err)}`, { cause: err })),
    );
  });
}

/**
 * The phone listener's port, or null when device access is off or the daemon cannot say. Asked of
 * the daemon so the port Tailscale Serve is pointed at is never one a page named.
 */
export async function daemonPhonePort(
  conn: DaemonConnection,
  timeoutMs = 3000,
): Promise<number | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${conn.port}/phone`, {
      headers: { Authorization: `Bearer ${conn.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const state = PhoneState.parse(await res.json());
    return state.enabled ? state.port : null;
  } catch {
    return null;
  }
}

/**
 * The daemon's flight list, or null if it cannot be read (then Quit and Update ask anyway). A
 * daemon that accepts the request and never answers counts as unreadable after `timeoutMs`, so
 * Quit and Update always get an answer and can still stop it.
 */
export async function daemonFlights(
  conn: DaemonConnection,
  timeoutMs = 3000,
): Promise<FlightList | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${conn.port}/flights`, {
      headers: { Authorization: `Bearer ${conn.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return FlightList.parse(await res.json());
  } catch {
    return null;
  }
}
