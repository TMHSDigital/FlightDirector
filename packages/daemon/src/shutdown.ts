import type { Server } from 'node:http';
import type { FlightRegistry } from './flights.js';
import type { ResumeLog } from './resume.js';

/** How long Quit waits for pending JSON writes before the daemon exits anyway. */
export const SHUTDOWN_WRITE_WAIT_MS = 1000;

/**
 * Quit's wait while a clone runs (#617): git's helpers hold the clone's new folder open a moment
 * after git ends (#493), and the clone's jobs are kept in memory only, so a folder left now is
 * never removed. Inside the 5 seconds Electron main gives the daemon to stop (DAEMON_STOP_WAIT_MS).
 */
export const SHUTDOWN_CLONE_WAIT_MS = 4000;

/**
 * Quit: stop every flight and the server, then wait for the stores' pending writes (up to
 * `waitMs`), so the last change before Quit is not cut off. Flights stopped by Quit must stay
 * resumable, so flights.json stops recording before the PTYs are killed (their exits would
 * otherwise be saved).
 */
export async function shutdownDaemon(
  resume: Pick<ResumeLog, 'freeze' | 'settled'>,
  registry: Pick<FlightRegistry, 'shutdown'>,
  server: Pick<Server, 'close'>,
  stores: readonly { name?: string; settled(): Promise<void> }[] = [],
  waitMs = SHUTDOWN_WRITE_WAIT_MS,
): Promise<string[]> {
  resume.freeze();
  registry.shutdown();
  server.close();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  // What is still writing when the wait is up, by name, for the stop's line in daemon.log (#468).
  const all = [{ name: 'flights.json', settled: () => resume.settled() }, ...stores];
  const pending = new Set(all.map((s, i) => s.name ?? `store ${i}`));
  const writes = Promise.all(
    all.map((s, i) =>
      s
        .settled()
        .catch(() => {})
        .then(() => pending.delete(s.name ?? `store ${i}`)),
    ),
  );
  await Promise.race([writes, timeout]);
  clearTimeout(timer);
  return [...pending];
}

/** The parts of the process the daemon's stop is wired to. */
export interface StopSignals {
  stdin: { isTTY?: boolean; on(event: 'end', listener: () => void): unknown; resume(): unknown };
  on(event: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
}

/**
 * Stop once, whatever asks first: the parent closing our stdin (it quit or crashed; it holds
 * stdin open while it runs), or SIGINT or SIGTERM. `stop` runs once, told why, then `exit`, even
 * when it fails (which is logged, #468). Returns the stop, for anything else that ends the daemon.
 */
export function wireStop(
  proc: StopSignals,
  stop: (why: string) => Promise<void>,
  exit: () => void,
): (why?: string) => void {
  let stopping = false;
  const once = (why = 'asked to') => {
    if (stopping) return;
    stopping = true;
    void stop(why)
      .catch((err: unknown) => console.error('daemon: stopping failed:', err))
      .finally(exit);
  };
  if (!proc.stdin.isTTY) {
    proc.stdin.on('end', () => once('the app closed its connection'));
    proc.stdin.resume();
  }
  proc.on('SIGINT', () => once('SIGINT'));
  proc.on('SIGTERM', () => once('SIGTERM'));
  return once;
}

/** The daemon's last line in daemon.log (#468): why it stopped, how long that took, what was cut. */
export function stoppedLine(why: string, ms: number, pending: readonly string[]): string {
  return `daemon: stopped (${why}) in ${ms}ms${pending.length ? `; still writing when it exited: ${pending.join(', ')}` : ''}\n`;
}
