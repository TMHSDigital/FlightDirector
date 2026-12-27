// The tokens each flight's replies use (docs/SPEC.md, Tokens; #611), read from the usage numbers
// in its Claude Code transcript, and what the user changed in the session (#641). No message
// text is kept or logged.
import { createReadStream } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { FlightTokens } from '@fd/shared';
import { isInside, samePath } from './path-list.js';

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

/** How the output of the user's own commands starts in a transcript. */
const SAID = '<local-command-stdout>';
const MODEL_SET = /^<local-command-stdout>Set model to `?([^`\n<]+)/;
// The folder is in bold between the two.
const DIR_CHANGED =
  /\b(?:Added (?:directory )?(.+?) (?:as a working directory|to workspace)|Removed directory (.+?) from workspace)\b/g;

/** What the user changed in a session that `claude --resume` needs to be told, or not told. */
export interface SessionChanges {
  /**
   * The model chosen with /model, as `--model` takes it, '' for one with a name not known here;
   * null for none. The picker closed again says "Kept model".
   */
  model: string | null;
  /** Folders added with /add-dir, for the session, and folders taken out in /permissions. */
  dirs: string[];
  dropped: string[];
}

/** `Sonnet 5.6`, as Claude Code names a model to the user, as its id; '' for another form. Pure. */
export function modelId(name: string): string {
  if (/^claude-[\w.[\]-]+$/.test(name)) return name;
  const m = /^([A-Z][a-z]+) (\d+)(?:\.(\d+))?( \(1M context\))?$/.exec(name);
  if (!m) return '';
  const [, family = '', major, minor, long] = m;
  return `claude-${family.toLowerCase()}-${major}${minor ? `-${minor}` : ''}${long ? '[1m]' : ''}`;
}

/** Takes the change a transcript line tells of, at or after `since`, into `into`. Pure otherwise. */
export function lineChanges(line: string, since: number, into: SessionChanges): void {
  if (!line.includes(SAID)) return;
  let content: unknown;
  try {
    const e = JSON.parse(line) as {
      type?: unknown;
      timestamp?: unknown;
      message?: { content?: unknown };
    } | null;
    // Claude quoting it, or a file that holds it, is another kind of entry.
    if (e?.type !== 'user') return;
    if (typeof e.timestamp === 'string' && Date.parse(e.timestamp) < since) return;
    content = e.message?.content;
  } catch {
    return;
  }
  if (typeof content !== 'string' || !content.startsWith(SAID)) return;
  const said = stripVTControlCharacters(content);
  const model = MODEL_SET.exec(said)?.[1];
  if (model) into.model = modelId(model.trim());
  for (const [, added, removed] of said.matchAll(DIR_CHANGED)) {
    const dir = (added ?? removed) as string;
    if (!path.isAbsolute(dir)) continue;
    into.dirs = into.dirs.filter((d) => !samePath(d, dir));
    into.dropped = into.dropped.filter((d) => !samePath(d, dir));
    (added ? into.dirs : into.dropped).push(dir);
  }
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

  /**
   * What the user changed in this transcript's session since then (#641), on top of `before`. No
   * hook tells, and until the next turn nothing else does. `before` when it cannot be read.
   */
  async changes(
    transcript: string,
    since: number,
    before: SessionChanges,
  ): Promise<SessionChanges> {
    const into = { ...before, dirs: [...before.dirs], dropped: [...before.dropped] };
    try {
      const real = await this.#own(transcript);
      if (!real) return before;
      let rest: Buffer = Buffer.alloc(0);
      for await (const chunk of createReadStream(real, { highWaterMark: 1024 * 1024 })) {
        const text = Buffer.concat([rest, chunk as Buffer]);
        const end = text.lastIndexOf(0x0a) + 1;
        rest = text.subarray(end);
        const whole = text.subarray(0, end);
        // Nearly always not there: then nothing is decoded.
        if (!whole.includes(SAID)) continue;
        for (const line of whole.toString('utf8').split('\n')) lineChanges(line, since, into);
      }
      return into;
    } catch {
      return before;
    }
  }

  /** Where a transcript really is, or null for anything but a .jsonl in Claude Code's folder. */
  async #own(transcript: string): Promise<string | null> {
    if (path.extname(transcript).toLowerCase() !== '.jsonl') return null;
    const real = await realpath(transcript);
    const folders = await Promise.all(this.#folders().map((f) => realpath(f).catch(() => null)));
    return folders.some((f) => f !== null && isInside(real, f)) ? real : null;
  }

  /** Forget a flight that was closed. */
  forget(flightId: string): void {
    this.#readings.delete(flightId);
    this.#chains.delete(flightId);
  }

  async #see(flightId: string, transcript: string, event: string): Promise<FlightTokens | null> {
    const real = await this.#own(transcript);
    if (!real) return null;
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
