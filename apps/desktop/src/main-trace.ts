// Electron main's events for the detailed trace (docs/SPEC.md, Detailed logging, #406): the
// daemon starting and stopping, updates, window control, Tailscale, and IPC messages. Sent to the
// daemon's POST /trace every two seconds with the app's token; the daemon keeps them only while
// detailed logging is at debug or above, and redacts them. It never throws.
import type { DaemonConnection, WindowTraceEvent } from '@fd/shared';

type Sender = (events: WindowTraceEvent[]) => Promise<void>;

const EVERY_MS = 2000;
const BATCH = 500;
/** Kept while the daemon cannot be reached (it is restarting); the oldest go first. */
const MAX_WAITING = 2000;

export class MainTrace {
  readonly #send: Sender;
  #queue: WindowTraceEvent[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(send: Sender) {
    this.#send = send;
  }

  event(c: string, e: string, id: Record<string, string> = {}, d?: Record<string, unknown>): void {
    this.#queue.push({
      t: Date.now(),
      proc: 'main',
      c,
      e,
      ...(Object.keys(id).length ? { id } : {}),
      ...(d ? { d } : {}),
    });
    if (this.#queue.length > MAX_WAITING) this.#queue.splice(0, this.#queue.length - MAX_WAITING);
    this.#timer ??= setTimeout(() => void this.flush(), EVERY_MS);
    this.#timer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    while (this.#queue.length > 0) {
      const batch = this.#queue.splice(0, BATCH);
      try {
        await this.#send(batch);
      } catch {
        // The daemon is down (restarting, or it crashed): the batch waits for it, so the crash
        // event reaches the restarted daemon too (#429). The oldest go first past MAX_WAITING.
        this.#queue = [...batch, ...this.#queue].slice(-MAX_WAITING);
        this.#timer ??= setTimeout(() => void this.flush(), EVERY_MS);
        this.#timer.unref?.();
        return;
      }
    }
  }
}

/** What one of Electron's own processes uses: the fields of app.getAppMetrics() read here. */
interface AppMetric {
  type: string;
  memory: { workingSetSize: number };
}

/**
 * The app's own memory by kind of process, for the regular line (#709): main, the windows, and
 * the rest (the GPU process and helpers). Flights are not in it: Electron did not start them.
 */
export function appMemory(metrics: readonly AppMetric[]) {
  const mb = (is: (type: string) => boolean) =>
    Math.round(
      metrics.filter((m) => is(m.type)).reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024,
    );
  return {
    mainMb: mb((t) => t === 'Browser'),
    windowsMb: mb((t) => t === 'Tab'),
    otherMb: mb((t) => t !== 'Browser' && t !== 'Tab'),
  };
}

/** A sender to the daemon's POST /trace, with the connection as it is now (it changes on a restart). */
export function traceSender(conn: DaemonConnection): Sender {
  return async (events) => {
    await fetch(`http://127.0.0.1:${conn.port}/trace`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
      signal: AbortSignal.timeout(3000),
    });
  };
}
