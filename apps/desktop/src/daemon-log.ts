// The daemon's stderr, kept on disk. A packaged Windows app has no console, so without this the
// daemon's messages (a store file set aside, a failed save, a crash) would be lost. It does not
// import electron, so it can be unit tested.
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/**
 * The log file in `dir`. When it passes `maxBytes` it becomes `daemon.old.log` and starts over.
 * Every line in it starts with the time it was written (ISO, UTC), so an error can be placed
 * against a mission's log or a flight's transcript.
 */
/** How long after a failed rename to daemon.old.log the next one is tried. */
export const ROTATE_RETRY_MS = 60_000;

/** A pairing line as versions before #560 wrote it, up to the paired device's login. */
const PAIRED_AS = /^((?:\S+Z )*phone .*: paired), as .*$/gm;

/**
 * Take the login out of the pairing lines an older version left in `file` (#710), in one step, so
 * a failure leaves the file as it was. Read as latin1, so every other byte is written back as it
 * is. A file with no such line, as after the first time, is not written.
 */
function dropPairedLogins(file: string): void {
  const beside = `${file}.tmp`;
  try {
    const text = readFileSync(file, 'latin1');
    const clean = text.replace(PAIRED_AS, '$1');
    if (clean === text) return;
    writeFileSync(beside, clean, 'latin1');
    renameSync(beside, file);
  } catch {
    // No such file, or it is held open: tried again at the next start.
    try {
      rmSync(beside, { force: true });
    } catch {
      // Overwritten by the next try.
    }
  }
}

export class DaemonLog {
  readonly file: string;
  readonly #old: string;
  readonly #maxBytes: number;
  readonly #now: () => Date;
  #size = 0;
  /** The end of what this run wrote, without the times, for the crash dialog. */
  #recent = '';
  /** The last write ended inside a line, so what comes next continues it. */
  #midLine = false;
  /** Not before this does a rename to daemon.old.log try again, after one failed. */
  #rotateAt = new Date(0);

  constructor(dir: string, maxBytes = 1024 * 1024, now: () => Date = () => new Date()) {
    this.file = path.join(dir, 'daemon.log');
    this.#old = path.join(dir, 'daemon.old.log');
    this.#maxBytes = maxBytes;
    this.#now = now;
    try {
      mkdirSync(dir, { recursive: true });
      dropPairedLogins(this.file);
      dropPairedLogins(this.#old);
      this.#size = statSync(this.file).size;
    } catch {
      this.#size = 0;
    }
  }

  /**
   * Start a new run: a header line, with `about` (the app's version and the daemon's pid, #468)
   * when given, and an empty tail for the crash dialog.
   */
  start(now = this.#now(), about?: string): void {
    this.#recent = '';
    // The last run may have stopped inside a line.
    this.#append(
      `${this.#midLine ? '\n' : ''}--- daemon started ${now.toISOString()}${about ? ` (${about})` : ''} ---\n`,
    );
    this.#midLine = false;
  }

  /**
   * Append daemon output, each line after the time it arrived. Logging never throws: a full disk
   * must not break the app.
   */
  write(chunk: string | Buffer): void {
    const text = chunk.toString();
    this.#recent = (this.#recent + text).slice(-8192);
    this.#append(this.#timed(text));
  }

  /**
   * `text` with the time before each line that starts in it. A chunk can end inside a line and
   * the next one carry on: that line keeps the one time it started with. Empty lines stay empty.
   */
  #timed(text: string): string {
    const time = `${this.#now().toISOString()} `;
    let out = '';
    for (const part of text.split(/(?<=\n)/)) {
      if (part === '') continue;
      const empty = part === '\n' || part === '\r\n';
      out += this.#midLine || empty ? part : time + part;
      this.#midLine = !part.endsWith('\n');
    }
    return out;
  }

  /** The last `n` lines this run wrote. */
  tail(n: number): string {
    return lastLines(this.#recent, n);
  }

  #append(text: string): void {
    const bytes = Buffer.byteLength(text);
    if (this.#size > 0 && this.#size + bytes > this.#maxBytes && this.#now() >= this.#rotateAt) {
      // Apart from the write (#492): a file held open (an antivirus scan, an editor showing
      // daemon.old.log) fails the rename, and the line still goes in, past the cap for a while.
      try {
        renameSync(this.file, this.#old);
        this.#size = 0;
      } catch {
        this.#rotateAt = new Date(this.#now().getTime() + ROTATE_RETRY_MS);
      }
    }
    try {
      appendFileSync(this.file, text);
      this.#size += bytes;
    } catch {
      // Best effort only.
    }
  }
}

/** The last `n` non-empty lines of `text`, joined with newlines. */
export function lastLines(text: string, n: number): string {
  if (n <= 0) return '';
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(-n)
    .join('\n');
}
