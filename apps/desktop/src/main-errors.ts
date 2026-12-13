// Electron main's own failures, kept in daemon.log (#461). The installed app has no console, so
// without this an error in main, or a failure main only showed in a dialog, is lost. It does not
// import electron, so it can be unit tested.
import { errorText } from '@fd/shared';

/** The most of one error's stack kept: enough to place it, not a wall of frames. */
const MAX_STACK_LINES = 6;

/** One line (or a few, for a stack) for daemon.log: `main: <what>: <error>`. Never throws. */
export function mainErrorLine(what: string, err?: unknown): string {
  try {
    if (err === undefined) return `main: ${what}\n`;
    const detail =
      err instanceof Error && err.stack
        ? err.stack.split(/\r?\n/).slice(0, MAX_STACK_LINES).join('\n')
        : errorText(err);
    return `main: ${what}: ${detail}\n`;
  } catch {
    return `main: ${what}\n`;
  }
}

/** The part of `process` main listens on, so a test can pass an EventEmitter. */
export interface MainErrorSource {
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (err: unknown) => void): unknown;
}

/**
 * A throw in one of main's callbacks, or a rejection nobody handled, is written to daemon.log and
 * main carries on, as the daemon does: main ending would close the daemon's stdin and stop every
 * flight, which only Quit may do. Electron's own dialog for an uncaught exception is not shown.
 */
export function logMainErrors(source: MainErrorSource, write: (text: string) => void): void {
  const handle = (what: string) => (err: unknown) => {
    try {
      write(mainErrorLine(what, err));
    } catch {
      // Logging failed; the flights matter more than the line.
    }
  };
  source.on('uncaughtException', handle('uncaught exception'));
  source.on('unhandledRejection', handle('unhandled rejection'));
}
