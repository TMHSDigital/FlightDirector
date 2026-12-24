// The Assistant log (docs/SPEC.md, Assistant): every action the Assistant takes in the app, one
// JSON line each in the app's data, marked "by Assistant", with the text it sent. It stays on
// this machine: the diagnostics report does not read it.
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  AssistantLogEntry,
  type AssistantLogQuery,
  MAX_ASSISTANT_LOG_TEXT,
  type TurnStarter,
} from '@fd/shared';
import { scrubSecrets } from './diagnostics.js';
import { readTail } from './missions.js';

/** The longest line (see MAX_ASSISTANT_LOG_TEXT). */
export const MAX_LOG_TEXT = MAX_ASSISTANT_LOG_TEXT;
export { AssistantLogEntry };

/** Past this size the log starts again; the one before it is kept beside it as `.old`. */
export const MAX_ASSISTANT_LOG_BYTES = 4 * 1024 * 1024;
/** How many lines one read gives, and how much of the file it looks at. */
export const MAX_LOG_READ = 200;
const MAX_LOG_READ_BYTES = 1024 * 1024;
/** How many lines are kept when there is no file (tests, a daemon without a data folder). */
const MAX_MEMORY = 2000;

export class AssistantLog {
  readonly #file: string | null;
  readonly #now: () => number;
  #memory: AssistantLogEntry[] = [];
  /** Writes go one after another, so lines never interleave and the size check is true. */
  #queue: Promise<void> = Promise.resolve();
  /** The Assistant's turn now, and who started it (#542); none between turns. */
  #turn: () => { turn: number; startedBy: TurnStarter } | null = () => null;

  /** Told each action done: a line of the Assistant's with no outcome to it (#694). */
  onDone: (tool: string) => void = () => {};

  constructor(file: string | null, now: () => number = Date.now) {
    this.#file = file;
    this.#now = now;
  }

  /** Where each line learns the Assistant's turn (#542). */
  setTurnSource(source: () => { turn: number; startedBy: TurnStarter } | null): void {
    this.#turn = source;
  }

  /**
   * Add a line, with secrets taken out as the activity record takes them (#622): a token the user
   * had the Assistant type into a flight is not kept in plain text. A log that cannot be written
   * is reported, never thrown.
   */
  add(entry: { tool: string; text: string; outcome?: string | undefined }): Promise<void> {
    const line = AssistantLogEntry.parse({
      at: this.#now(),
      by: 'Assistant',
      tool: entry.tool.slice(0, 64),
      text: scrubSecrets(entry.text).slice(0, MAX_LOG_TEXT),
      ...(entry.outcome ? { outcome: scrubSecrets(entry.outcome).slice(0, 200) } : {}),
      ...(this.#turnNow() ?? {}),
    });
    if (!line.outcome) this.onDone(line.tool);
    const file = this.#file;
    if (!file) {
      this.#memory = [...this.#memory, line].slice(-MAX_MEMORY);
      return Promise.resolve();
    }
    this.#queue = this.#queue
      .then(async () => {
        await mkdir(path.dirname(file), { recursive: true });
        const size = await stat(file).then(
          (s) => s.size,
          () => 0,
        );
        if (size > MAX_ASSISTANT_LOG_BYTES) await rename(file, oldLog(file));
        await appendFile(file, `${JSON.stringify(line)}\n`, 'utf8');
      })
      .catch((err: unknown) => console.error('daemon: could not write the Assistant log:', err));
    return this.#queue;
  }

  /**
   * The newest lines, oldest first: at most `keep`, from at most the last MAX_LOG_READ_BYTES of
   * the file. A line that is not a log entry is skipped; a log that cannot be read is empty.
   */
  async read(keep = MAX_LOG_READ): Promise<AssistantLogEntry[]> {
    if (!this.#file) return this.#memory.slice(-keep);
    await this.#queue;
    const tail = await readTail(this.#file, MAX_LOG_READ_BYTES).catch(() => null);
    if (!tail) return [];
    // Cut part way into the file, its first line is only the rest of one.
    const whole = tail.cut
      ? tail.text.slice(tail.text.indexOf('\n') + 1 || tail.text.length)
      : tail.text;
    return whole
      .split('\n')
      .filter(Boolean)
      .slice(-keep)
      .flatMap((line) => {
        try {
          const parsed = AssistantLogEntry.safeParse(JSON.parse(line));
          return parsed.success ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
  }

  #turnNow(): { turn: number; startedBy: TurnStarter } | null {
    try {
      return this.#turn();
    } catch {
      return null;
    }
  }

  /**
   * The newest lines that match `query`, oldest first, at most `keep` (#442): those before a time,
   * of some tools, or whose outcome starts with a word. It reads the whole of the current log
   * (at most a little past 4 MiB), so older lines can be paged back to its start.
   */
  async find(query: AssistantLogQuery, keep = MAX_LOG_READ): Promise<AssistantLogEntry[]> {
    const wanted = (e: AssistantLogEntry) =>
      (query.before === undefined || e.at < query.before) &&
      (!query.tools?.length || query.tools.includes(e.tool)) &&
      (query.outcome === undefined || (e.outcome ?? '').startsWith(query.outcome));
    if (!this.#file) return this.#memory.filter(wanted).slice(-keep);
    await this.#queue;
    const text = await readFile(this.#file, 'utf8').catch(() => '');
    const out: AssistantLogEntry[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const parsed = AssistantLogEntry.safeParse(JSON.parse(line));
        if (parsed.success && wanted(parsed.data)) out.push(parsed.data);
      } catch {
        // A line that is not a log entry is skipped.
      }
    }
    return out.slice(-keep);
  }

  /** The lines kept in memory, when there is no file. */
  memory(): AssistantLogEntry[] {
    return [...this.#memory];
  }

  /** Resolves once every line added so far is written. */
  settled(): Promise<void> {
    return this.#queue;
  }
}

/** Where the log before this one is kept: `assistant-log.old.jsonl` beside `assistant-log.jsonl`. */
export function oldLog(file: string): string {
  const { dir, name, ext } = path.parse(file);
  return path.join(dir, `${name}.old${ext}`);
}
