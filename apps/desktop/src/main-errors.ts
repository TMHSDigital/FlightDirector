// Electron main's own failures, kept in daemon.log (#461). The installed app has no console, so
// without this an error in main, or a failure main only showed in a dialog, is lost. It does not
// import electron, so it can be unit tested.
import { errorText } from '@fd/shared';
import type { WebContents } from 'electron';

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

/**
 * A window's page that could not load, whose preload failed, or that stopped (or started again)
 * answering, in daemon.log (#463). Never its URL, which can carry the page's address. A test
 * passes an EventEmitter; the type is only Electron's, nothing of it is loaded here.
 */
export function watchWindow(
  page: Pick<WebContents, 'on'>,
  name: string,
  write: (text: string) => void,
): void {
  page.on('did-fail-load', (_e, code, what, _url, main) => {
    if (main) write(mainErrorLine(`the ${name} did not load (${code} ${what})`));
  });
  page.on('preload-error', (_e, _path, err) =>
    write(mainErrorLine(`the ${name}'s preload failed`, err)),
  );
  page.on('unresponsive', () => write(mainErrorLine(`the ${name} stopped responding`)));
  page.on('responsive', () => write(mainErrorLine(`the ${name} responds again`)));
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
