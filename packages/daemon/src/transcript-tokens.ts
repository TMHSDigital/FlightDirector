// The tokens each flight's replies use (docs/SPEC.md, Tokens; #611), read from the usage numbers
// in its Claude Code transcript. Only numbers are read: no message text is kept or logged.
import { open, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightTokens } from '@fd/shared';
import { isInside } from './path-list.js';

/** The most of a transcript read after one turn; the rest is read after the next. */
export const MAX_TRANSCRIPT_READ = 4 * 1024 * 1024;

/** How many reply ids are kept per flight to count each reply once. */
const MAX_SEEN = 10_000;

const ZERO: FlightTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Claude Code's projects folders, where its transcripts are: its config folder's, or ~/.claude's. */
export function projectsFolders(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string[] {
  const own = path.join(home, '.claude', 'projects');
  const config = env.CLAUDE_CONFIG_DIR?.trim();
  return config ? [path.join(config, 'projects'), own] : [own];
}

const count = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;

/**
 * The usage of one transcript line, and the id of the reply it belongs to, or null when it is not
 * a reply with usage. Claude Code writes one reply as several lines that repeat its usage, so the
 * id is what counts it once. Pure.
 */
export function lineUsage(line: string): { id: string; tokens: FlightTokens } | null {
  // Most lines are prompts and tool results: not parsed at all.
  if (!line.includes('"usage"')) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof entry !== 'object' || entry === null) return null;
  const e = entry as { type?: unknown; requestId?: unknown; message?: unknown };
  if (e.type !== 'assistant' || typeof e.message !== 'object' || e.message === null) return null;
  const message = e.message as { id?: unknown; usage?: unknown };
  if (typeof message.usage !== 'object' || message.usage === null) return null;
  const u = message.usage as Record<string, unknown>;
  const id =
    typeof message.id === 'string'
      ? message.id
      : typeof e.requestId === 'string'
        ? e.requestId
        : null;
  if (!id) return null;
  return {
    id,
    tokens: {
      input: count(u.input_tokens),
      output: count(u.output_tokens),
      cacheRead: count(u.cache_read_input_tokens),
      cacheWrite: count(u.cache_creation_input_tokens),
    },
  };
}

const add = (a: FlightTokens, b: FlightTokens): FlightTokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});

interface Reading {
  path: string;
  offset: number;
  seen: Set<string>;
  totals: FlightTokens;
}

/**
 * Each flight's tokens. A transcript is first seen at its size then, so a resumed session counts
 * only what this run adds; after each turn the lines written since are read, bounded, from a file
 * that must be a .jsonl inside Claude Code's projects folder (no link out of it).
 */
export class TranscriptTokens {
  readonly #readings = new Map<string, Reading>();
  /** Each flight's reads, one at a time. */
  readonly #chains = new Map<string, Promise<unknown>>();
  readonly #folders: () => string[];

  constructor(folders: () => string[] = () => projectsFolders()) {
    this.#folders = folders;
  }

  /**
   * A hook naming the flight's transcript. A turn's end reads what was written since; any other
   * event only marks where a new transcript starts. Resolves to the flight's totals when they
   * changed, else null. Never throws.
   */
  see(flightId: string, transcript: string, event: string): Promise<FlightTokens | null> {
    const chain = (this.#chains.get(flightId) ?? Promise.resolve()).then(() =>
      this.#see(flightId, transcript, event).catch(() => null),
    );
    this.#chains.set(flightId, chain);
    return chain;
  }

  /** Forget a flight that was closed. */
  forget(flightId: string): void {
    this.#readings.delete(flightId);
    this.#chains.delete(flightId);
  }

  async #see(flightId: string, transcript: string, event: string): Promise<FlightTokens | null> {
    if (path.extname(transcript).toLowerCase() !== '.jsonl') return null;
    const real = await realpath(transcript);
    const folders = await Promise.all(this.#folders().map((f) => realpath(f).catch(() => null)));
    if (!folders.some((f) => f !== null && isInside(real, f))) return null;
    const size = (await stat(real)).size;
    let reading = this.#readings.get(flightId);
    if (!reading || reading.path !== real) {
      // A new transcript (the flight's first, or one /clear started): counted from here on.
      const totals = reading?.totals ?? ZERO;
      reading = { path: real, offset: size, seen: new Set(), totals };
      this.#readings.set(flightId, reading);
      return null;
    }
    if (event !== 'Stop' && event !== 'StopFailure' && event !== 'SessionEnd') return null;
    if (size < reading.offset) {
      // Rewritten shorter: count from its new end.
      reading.offset = size;
      return null;
    }
    const want = Math.min(size - reading.offset, MAX_TRANSCRIPT_READ);
    if (want <= 0) return null;
    const buffer = Buffer.alloc(want);
    const file = await open(real, 'r');
    let got = 0;
    try {
      got = (await file.read(buffer, 0, want, reading.offset)).bytesRead;
    } finally {
      await file.close();
    }
    const text = buffer.subarray(0, got);
    const end = text.lastIndexOf(0x0a);
    // A line longer than one read (a huge tool result) is skipped; a line still being written waits.
    if (end < 0) {
      if (got === MAX_TRANSCRIPT_READ) reading.offset += got;
      return null;
    }
    reading.offset += end + 1;
    let totals = reading.totals;
    for (const line of text.subarray(0, end).toString('utf8').split('\n')) {
      const usage = lineUsage(line);
      if (!usage || reading.seen.has(usage.id)) continue;
      if (reading.seen.size >= MAX_SEEN) reading.seen.clear();
      reading.seen.add(usage.id);
      totals = add(totals, usage.tokens);
    }
    if (totals === reading.totals) return null;
    reading.totals = totals;
    return totals;
  }
}
