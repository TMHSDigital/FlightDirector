// The daemon's stderr without blocking its event loop (#568). Node makes a stderr that is a pipe
// blocking on Windows (and on Linux), so while Electron main is slow to read it (it appends each
// chunk to daemon.log), every log line the daemon writes waits, and no hook is answered
// meanwhile: a stall whose line says nothing was in progress. Here the writes go through an
// fs.WriteStream on the same descriptor instead, which writes in the thread pool, in order. Lines
// past a cap while main reads nothing are dropped and counted, never kept without limit.
import fs from 'node:fs';

/** Unwritten stderr kept at most; past it, lines are dropped until it drains. */
export const MAX_QUEUED_STDERR = 4 * 1024 * 1024;

export interface StderrLike {
  isTTY?: boolean;
  write: (chunk: string | Uint8Array, ...rest: unknown[]) => boolean;
}

export interface QueuedWriter {
  write(chunk: string | Uint8Array, done?: (err?: Error | null) => void): boolean;
  readonly writableLength: number;
  once(event: 'drain', listener: () => void): unknown;
}

/** The process's own stderr, as the narrow shape used here (its write has many overloads). */
const processStderr = (): StderrLike => process.stderr as unknown as StderrLike;

/** Puts `stderr.write` through `out`, dropping what comes past `max` unwritten bytes, counted. */
export function queueStderr(
  stderr: StderrLike,
  out: QueuedWriter,
  max: number = MAX_QUEUED_STDERR,
): void {
  let dropped = 0;
  stderr.write = (chunk: string | Uint8Array, ...rest: unknown[]) => {
    const done = rest.find((r): r is (err?: Error | null) => void => typeof r === 'function');
    if (out.writableLength >= max) {
      dropped += 1;
      // A caller waiting for its line (the last one at a stop) is not left waiting.
      done?.(null);
      return false;
    }
    if (dropped > 0) {
      out.write(`daemon: ${dropped} log lines were dropped while daemon.log was not being read\n`);
      dropped = 0;
    }
    return out.write(chunk, done);
  };
}

/** From here on the daemon's stderr is written without blocking, when it is not a terminal. */
export function unblockStderr(stderr: StderrLike = processStderr()): void {
  if (stderr.isTTY) return;
  const out = fs.createWriteStream('', { fd: 2, autoClose: false });
  // A failed write (main gone) must not become a stray error: the line is lost either way.
  out.on('error', () => {});
  queueStderr(stderr, out);
}

/** Waits until what stderr was given is written, at most `ms`: before the daemon exits. */
export function flushStderr(ms = 2000, stderr: StderrLike = processStderr()): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    stderr.write('', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
