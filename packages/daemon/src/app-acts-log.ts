// What connected apps did or tried (docs/SPEC.md, Connected apps, Answering by voice; #712), for
// the user to read and to clear. One line for each, the oldest dropped.
import { appendFile, readFile } from 'node:fs/promises';
import { ActsLogLine, parseMessage } from '@fd/shared';
import { writeFlushed } from './json-file.js';

const KEPT = 500;

export class ActsLog {
  readonly #file: string | null;
  #lines: ActsLogLine[] | null = null;
  #turn: Promise<void> = Promise.resolve();
  #written = 0;
  /** The file could not be read, so it is left alone and this run's lines are only in memory. */
  #unread = false;

  constructor(file: string | null) {
    this.#file = file;
  }

  add(line: ActsLogLine): void {
    this.#queue(async () => {
      const lines = await this.#read();
      lines.push(line);
      if (lines.length > KEPT) lines.splice(0, lines.length - KEPT);
      if (!this.#file || this.#unread) return;
      if (++this.#written > 2 * KEPT) {
        await writeFlushed(this.#file, lines.map(toLine).join(''));
        this.#written = lines.length;
      } else await appendFile(this.#file, toLine(line));
    });
  }

  /** Empty the list, on the disk too: also one that could not be read. */
  async clear(): Promise<void> {
    let failed: unknown;
    await this.#queue(async () => {
      try {
        if (this.#file) await writeFlushed(this.#file, '');
        this.#lines = [];
        this.#written = 0;
        this.#unread = false;
      } catch (err) {
        failed = err;
      }
    });
    if (failed) throw failed;
  }

  /** The newest first. */
  async last(): Promise<ActsLogLine[]> {
    let lines: ActsLogLine[] = [];
    await this.#queue(async () => {
      lines = [...(await this.#read())].reverse();
    });
    return lines;
  }

  #queue(step: () => Promise<void>): Promise<void> {
    this.#turn = this.#turn
      .then(step)
      .catch((err: unknown) => console.error('daemon: the list of what apps did:', err));
    return this.#turn;
  }

  async #read(): Promise<ActsLogLine[]> {
    if (this.#lines) return this.#lines;
    let text = '';
    if (this.#file) {
      text = await readFile(this.#file, 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return '';
        console.error('daemon: the list of what apps did:', err);
        this.#unread = true;
        return '';
      });
    }
    const all = text.split('\n').filter(Boolean);
    this.#written = all.length;
    // A line that was cut off while it was written is left out.
    this.#lines = all.flatMap((line) => parseMessage(ActsLogLine, line) ?? []).slice(-KEPT);
    if (this.#unread) {
      const text = 'The saved list could not be read, so this one starts here';
      this.#lines.push({ at: Date.now(), app: 'FlightDirector', text });
    }
    return this.#lines;
  }
}
const toLine = (line: ActsLogLine) => `${JSON.stringify(line)}\n`;
