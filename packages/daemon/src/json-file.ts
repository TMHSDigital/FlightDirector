import { open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';

/** Codes Windows returns while another process (antivirus, indexer, backup) holds the target. */
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const TRIES = 5;
const DELAY_MS = 50;

/** Runs `fn`, trying again a few times while the file it touches is busy. */
export async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (attempt >= TRIES || !BUSY_CODES.has(code)) throw err;
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS * attempt));
    }
  }
}

export type Rename = (from: string, to: string) => Promise<void>;

function renameWithRetry(from: string, to: string, move: Rename = rename): Promise<void> {
  return withRetry(() => move(from, to));
}

export type ReadText = (file: string) => Promise<string>;

const readUtf8: ReadText = async (file) => (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');

/**
 * A file's text, or null if it does not exist. Only ENOENT means missing: a busy file is read
 * again, and any other error throws, so a file that exists is never taken for an empty one and
 * overwritten.
 */
export async function readIfExists(
  file: string,
  read: ReadText = readUtf8,
): Promise<string | null> {
  try {
    return await withRetry(() => read(file));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** What writeFlushed needs of a file handle (fs.promises.open in the app). */
export type OpenFile = (
  file: string,
  flags: string,
) => Promise<{
  writeFile(text: string, encoding: 'utf8'): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}>;

/**
 * Writes a file and flushes it to the disk before returning. Without the flush, a rename over the
 * target can reach the disk before the text does, and a power cut then leaves the target empty.
 */
export async function writeFlushed(file: string, text: string, openFile: OpenFile = open) {
  const handle = await openFile(file, 'w');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Writes JSON to a temp file, flushes it, then renames it over the target, so a crash never leaves
 * half a file. Writes through one writer run in order, so a slow write cannot land after a newer
 * one. A failed write rejects only its own promise; later writes still run.
 */
export class JsonFileWriter {
  readonly #file: string;
  readonly #rename: Rename;
  #queue: Promise<void> = Promise.resolve();
  /** The write waiting behind the one in progress, until it starts. */
  #next: { data: unknown; result: Promise<void> } | null = null;

  /** `move` replaces fs.rename in tests. */
  constructor(file: string, move: Rename = rename) {
    this.#file = file;
    this.#rename = move;
  }

  /**
   * A write that has not started yet is replaced by a newer one: only the newest data is written,
   * and both promises settle with that write.
   */
  write(data: unknown): Promise<void> {
    if (this.#next) {
      this.#next.data = data;
      return this.#next.result;
    }
    const file = this.#file;
    const move = this.#rename;
    const next = { data, result: Promise.resolve() };
    const run = async () => {
      if (this.#next === next) this.#next = null;
      const tmp = `${file}.tmp`;
      await writeFlushed(tmp, JSON.stringify(next.data, null, 2));
      await renameWithRetry(tmp, file, move);
    };
    next.result = this.#queue.then(run);
    this.#next = next;
    this.#queue = next.result.catch(() => {});
    return next.result;
  }

  /** Resolves once every write started so far has finished. */
  settled(): Promise<void> {
    return this.#queue;
  }
}

/**
 * Renames a file that failed to load to `<name>.corrupt-<time><ext>` next to it, so the next save
 * cannot destroy what the user had, and logs it. False if it could not be renamed: then the caller
 * must not save over the file either. A file that is no longer there was kept aside by another
 * reader of the same file a moment ago (several requests read settings.json as the app opens),
 * so there is nothing left to save over and it counts as kept.
 */
export async function keepAside(file: string, reason: string): Promise<boolean> {
  const { dir, name, ext, base } = path.parse(file);
  const aside = path.join(dir, `${name}.corrupt-${Date.now()}${ext}`);
  try {
    await renameWithRetry(file, aside);
    console.error(`daemon: ${base} could not be loaded (${reason}); kept it as ${aside}`);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true;
    console.error(`daemon: ${base} could not be loaded (${reason}) or kept aside:`, err);
    return false;
  }
}
