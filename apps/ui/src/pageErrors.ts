// A window's errors, kept in daemon.log whatever the trace level (#463): one that broke drawing
// the window, or one the page did not catch. Before the page has connected they wait here, so an
// error while it loads is kept too. A page reports each error once, and at most MAX_PAGE_ERRORS,
// so a loop cannot fill the log. A phone has no route for them.
import { MAX_PAGE_ERRORS, type PageError } from '@fd/shared';

type Sender = (errors: PageError[]) => Promise<void>;

let sender: Sender | null = null;
let waiting: PageError[] = [];
const reported = new Set<string>();

/** The first frames of a stack (Chromium's, and React's component stack), without its message. */
const stackLines = (stack: string | undefined, keep: number) =>
  stack
    ?.split('\n')
    .filter((l) => /^\s*at\s/.test(l))
    .slice(0, keep)
    .join('\n') || undefined;

/** Report an error of this window's. Never throws. */
export function reportPageError(kind: string, err: unknown, componentStack?: string): void {
  try {
    const message = (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(
      0,
      1000,
    );
    const key = `${kind} ${message}`;
    if (reported.has(key) || reported.size >= MAX_PAGE_ERRORS) return;
    reported.add(key);
    const stack = [
      stackLines(err instanceof Error ? err.stack : undefined, 6),
      stackLines(componentStack, 8),
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 4000);
    const hash = typeof window === 'undefined' ? '' : window.location.hash;
    const proc: PageError['proc'] = /^#popout=/.test(hash) ? 'popout' : 'renderer';
    waiting.push({ proc, kind: kind.slice(0, 40), message, ...(stack ? { stack } : {}) });
    void flush();
  } catch {
    // Reporting must never be a second error.
  }
}

/** Where errors go once the page has connected: the daemon's POST /page-errors. */
export function setPageErrorSender(next: Sender | null): void {
  sender = next;
  void flush();
}

async function flush(): Promise<void> {
  const send = sender;
  if (!send || waiting.length === 0) return;
  const batch = waiting;
  waiting = [];
  await send(batch).catch(() => {});
}

/** Forget what was reported and waits, for tests. */
export function resetPageErrors(): void {
  sender = null;
  waiting = [];
  reported.clear();
}
