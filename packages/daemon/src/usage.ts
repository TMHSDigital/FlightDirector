// The plan's usage windows as flights' status lines report them (docs/SPEC.md, Plan usage; #640).
// Only the newest reading is kept, in memory: the windows are the account's, whichever flight said.
import { writeFile } from 'node:fs/promises';
import type http from 'node:http';
import { type PlanUsage, usageFromStatusLine, usageLine } from '@fd/shared';
import { readBody } from './http-body.js';
import type { Services } from './routes/types.js';

/** A status line's input is a few kilobytes: its session, folders, model, and the windows. */
export const MAX_STATUS_LINE_BODY = 64 * 1024;

/** In the hooks folder: when the last answer was given, in seconds, and the answer (#779). */
export const USAGE_LINE_FILE = 'usage-line.txt';

export class UsageStore {
  /** The file flights' status lines read before they post; null keeps none. */
  readonly #file: string | null;
  #writing = false;
  #usage: PlanUsage | null = null;
  readonly #listeners = new Set<(usage: PlanUsage | null) => void>();

  constructor(file: string | null = null) {
    this.#file = file;
  }

  /**
   * Leave the line just answered for the other flights' status lines (#779). None is left before
   * a flight has reported the windows, so the first report is not held up by a minute. A write
   * that fails changes nothing: the next status line posts again.
   */
  async keepLine(line: string, now: number): Promise<void> {
    if (this.#file === null || line === '' || this.#writing) return;
    this.#writing = true;
    await writeFile(this.#file, `${Math.floor(now / 1000)}\n${line}\n`).catch(() => {});
    this.#writing = false;
  }

  /** The newest reading, or null before any flight has reported one. */
  usage(): PlanUsage | null {
    return this.#usage;
  }

  /** Keep `reading` as the newest; listeners hear when the windows changed. */
  record(reading: PlanUsage): void {
    const before = JSON.stringify(this.#usage?.windows ?? null);
    this.#usage = reading;
    if (JSON.stringify(reading.windows) === before) return;
    for (const listener of this.#listeners) listener(reading);
  }

  onChange(listener: (usage: PlanUsage | null) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/**
 * POST /status-line/<flightId>: a flight's status line passing on its input, with that flight's
 * own hook token. Only the rate_limits are read; nothing else of it is kept or logged. The answer
 * is the line the flight's status line shows, as plain text.
 */
export async function handleStatusLine(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  services: Pick<Services, 'registry' | 'usage'>,
  flightId: string,
  presented: string | null,
  now = Date.now(),
): Promise<void> {
  if (!services.registry.hookTokenMatches(flightId, presented)) {
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('');
    return;
  }
  const raw = await readBody(req, MAX_STATUS_LINE_BODY);
  let input: unknown = null;
  try {
    input = raw === null ? null : JSON.parse(raw);
  } catch {
    input = null;
  }
  const reading = usageFromStatusLine(input, now);
  if (reading) services.usage.record(reading);
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  const line = usageLine(services.usage.usage(), now);
  // Only an answer to new numbers, or a flight with none could keep the others from telling theirs.
  if (reading) void services.usage.keepLine(line, now);
  res.end(line);
}
