// The plan's usage windows as flights' status lines report them (docs/SPEC.md, Plan usage; #640).
// Only the newest reading is kept, in memory: the windows are the account's, whichever flight said.
import type http from 'node:http';
import { type PlanUsage, usageFromStatusLine, usageLine } from '@fd/shared';
import { readBody } from './http-body.js';
import type { Services } from './routes/types.js';

/** A status line's input is a few kilobytes: its session, folders, model, and the windows. */
export const MAX_STATUS_LINE_BODY = 64 * 1024;

export class UsageStore {
  #usage: PlanUsage | null = null;
  readonly #listeners = new Set<(usage: PlanUsage | null) => void>();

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
  res.end(usageLine(services.usage.usage(), now));
}
