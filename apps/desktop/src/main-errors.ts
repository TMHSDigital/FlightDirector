// Electron main's own failures, kept in daemon.log (#461). The installed app has no console, so
// without this an error in main, or a failure main only showed in a dialog, is lost. It does not
// import electron, so it can be unit tested.
import { type DaemonConnection, errorText, MAX_PAGE_ERRORS, type PageError } from '@fd/shared';
import type { WebContents } from 'electron';

/** Main's lines that say how things are, not that something failed: never in the error list. */
const MAIN_INFO = /^main: (?:the .+ responds again|installing )/;

/**
 * Main's failures for the daemon's error list (#593): Settings, Logs, its count, and Copy
 * diagnostics see only what passes through the daemon, and main writes its own lines straight to
 * daemon.log. Each line is sent once, at most MAX_PAGE_ERRORS in a run, and waits while the
 * daemon is down (restarting), as main's trace events do. Never throws.
 */
export class MainErrors {
  #send: ((errors: PageError[]) => Promise<void>) | null = null;
  #queue: PageError[] = [];
  #count = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;

  /** A line as mainErrorLine wrote it to daemon.log. */
  add(line: string): void {
    try {
      if (MAIN_INFO.test(line) || this.#count >= MAX_PAGE_ERRORS) return;
      this.#count += 1;
      const [first = '', ...rest] = line.trimEnd().split(/\r?\n/);
      const stack = rest.join('\n').slice(0, 4000);
      this.#queue.push({
        proc: 'main',
        kind: 'main',
        message: first.replace(/^main: /, '').slice(0, 1000),
        ...(stack ? { stack } : {}),
      });
      void this.flush();
    } catch {
      // Reporting must never be a second error.
    }
  }

  /** Where they go, the daemon as it is now (it changes on a restart). */
  connect(send: (errors: PageError[]) => Promise<void>): void {
    this.#send = send;
    void this.flush();
  }

  async flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const send = this.#send;
    if (!send || this.#queue.length === 0) return;
    const batch = this.#queue;
    this.#queue = [];
    try {
      await send(batch);
    } catch {
      this.#queue = [...batch, ...this.#queue].slice(-MAX_PAGE_ERRORS);
      this.#timer = setTimeout(() => void this.flush(), 2000);
      this.#timer.unref?.();
    }
  }
}

/** A sender to the daemon's POST /page-errors with the app's token; rejects unless it took them. */
export function errorsSender(conn: DaemonConnection): (errors: PageError[]) => Promise<void> {
  return async (errors) => {
    const res = await fetch(`http://127.0.0.1:${conn.port}/page-errors`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ errors }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  };
}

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
