// The page's own events for the detailed trace (docs/SPEC.md, Detailed logging, #406): a board
// built, a preset, a dialog, a message that failed its schema, an error caught. Kept here and sent
// to the daemon every two seconds while detailed logging is at debug or above; dropped at once
// otherwise. The daemon redacts and writes them.
import { HEALTH, HEALTH_EVERY_MS, traceLevelOn, type WindowTraceEvent } from '@fd/shared';
import { useBoard } from './store';

type Sender = (events: WindowTraceEvent[]) => Promise<void>;

const BATCH = 500;
const EVERY_MS = 2000;

let sender: Sender | null = null;
let queue: WindowTraceEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
/** A pop-out window's events say so. */
let proc: WindowTraceEvent['proc'] = 'renderer';

/** Where the events go: the daemon's POST /trace, set once the page has connected. */
export function setUiTraceSender(
  next: Sender | null,
  from: WindowTraceEvent['proc'] = 'renderer',
): void {
  sender = next;
  proc = from;
  stopHealth?.();
  stopHealth = next ? watchHealth() : null;
  if (!next) {
    queue = [];
    if (timer) clearTimeout(timer);
    timer = null;
  }
}

let stopHealth: (() => void) | null = null;

/** The page's memory and longest task, every HEALTH_EVERY_MS (#709). Returns how to stop. */
function watchHealth(): () => void {
  let longest = 0;
  let tasks = 0;
  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        tasks += 1;
        longest = Math.max(longest, entry.duration);
      }
    });
    observer.observe({ type: 'longtask' });
  } catch {
    // A browser that does not tell long tasks: the line then counts none.
  }
  const every = setInterval(() => {
    // Chromium's own, in no standard: the page's JavaScript memory.
    const { memory } = performance as { memory?: { usedJSHeapSize: number } };
    traceUi(
      HEALTH,
      'page',
      {},
      {
        ...(memory ? { heapMb: Math.round(memory.usedJSHeapSize / 1024 / 1024) } : {}),
        longestTaskMs: Math.round(longest),
        longTasks: tasks,
      },
    );
    longest = 0;
    tasks = 0;
  }, HEALTH_EVERY_MS);
  return () => {
    clearInterval(every);
    observer?.disconnect();
  };
}

/** One event of the page's, when detailed logging is at debug or above (HEALTH: at info). */
export function traceUi(
  c: string,
  e: string,
  id: Record<string, string> = {},
  d?: Record<string, unknown>,
): void {
  const state = useBoard.getState();
  // At Debug, or while Record a bug runs (#521).
  const on =
    traceLevelOn(state.settings.logging?.level, c === HEALTH ? 'info' : 'debug') ||
    state.recording.active !== null;
  if (!sender || !on) return;
  queue.push({
    t: Date.now(),
    proc,
    c,
    e,
    ...(Object.keys(id).length ? { id } : {}),
    ...(d ? { d } : {}),
  });
  timer ??= setTimeout(() => void flushUiTrace(), EVERY_MS);
}

/** Send what is queued, in batches the daemon takes. A batch that cannot be sent is dropped. */
export async function flushUiTrace(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const send = sender;
  while (queue.length > 0 && send) {
    const batch = queue.splice(0, BATCH);
    await send(batch).catch(() => {});
  }
}
