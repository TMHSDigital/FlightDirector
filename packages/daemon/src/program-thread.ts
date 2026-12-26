// git and gh started from a thread of their own (#568). Starting a process holds the thread that
// starts it until Windows has made it: a few milliseconds as a rule, up to seconds on a busy PC or
// disk, with no CPU used. The daemon starts git many times a minute, and no hook was answered
// meanwhile. Here only this thread waits.
import { type ExecFileException, execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { loopTime } from './stall-watch.js';

/** The only programs started this way: fixed commands as argument arrays, never a shell. */
export type Program = 'git' | 'gh';

export interface ProgramOptions {
  cwd?: string;
  env: Record<string, string>;
  timeout: number;
  maxBuffer?: number;
}

export interface ProgramResult {
  /** Why it failed, or null on exit 0. */
  err: ExecFileException | null;
  stdout: string;
  stderr: string;
}

/** Runs a program to its end; resolved, never rejected. */
export type RunProgram = (
  program: Program,
  args: readonly string[],
  options: ProgramOptions,
) => Promise<ProgramResult>;

/** Runs it from this thread. */
export const runHere: RunProgram = (program, args, options) =>
  new Promise<ProgramResult>((resolve) => {
    // Timed for a stall line, where this is the daemon's own thread.
    loopTime.time(`start ${program}`, () =>
      execFile(
        program,
        [...args],
        { ...options, encoding: 'utf8', windowsHide: true },
        (err, stdout, stderr) => resolve({ err, stdout, stderr }),
      ),
    );
    // One that cannot even be tried (a NUL in an argument) throws at once.
  }).catch((err: ExecFileException) => ({ err, stdout: '', stderr: '' }));

/** What the daemon asks of the thread. */
export interface RunRequest {
  id: number;
  program: Program;
  args: readonly string[];
  options: ProgramOptions;
}

/** An error's fields, which a message between threads would drop from an Error. */
type SentError = { message: string } & Pick<
  ExecFileException,
  'code' | 'signal' | 'killed' | 'cmd'
>;

/** What the thread answers. */
export interface RunAnswer {
  id: number;
  err: SentError | null;
  stdout: string;
  stderr: string;
}

interface Port<In, Out> {
  on(event: 'message', listener: (message: In) => void): unknown;
  postMessage(message: Out): void;
}

/** The thread's side: runs what it is asked to. */
export function serveRuns(port: Port<RunRequest, RunAnswer>, run: RunProgram = runHere): void {
  port.on('message', ({ id, program, args, options }) => {
    void run(program, args, options).then(({ err, stdout, stderr }) => {
      const sent = err && {
        message: err.message,
        code: err.code,
        signal: err.signal,
        killed: err.killed,
        cmd: err.cmd,
      };
      port.postMessage({ id, err: sent, stdout, stderr });
    });
  });
}

type Thread = Port<RunAnswer, RunRequest> & {
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'exit', listener: () => void): unknown;
  unref(): void;
};

/**
 * A RunProgram whose programs are started by one thread, started with the first. If the thread
 * fails, each run it had ends with that error, and the next run starts a new thread.
 */
export function threadRuns(
  start: () => Thread = () => new Worker(new URL('./program-worker.js', import.meta.url)),
): RunProgram {
  let nextId = 1;
  let current: { thread: Thread; waiting: Map<number, (result: ProgramResult) => void> } | null =
    null;
  const running = () => {
    if (current) return current;
    const thread = start();
    const waiting = new Map<number, (result: ProgramResult) => void>();
    const mine = { thread, waiting };
    const ended = (err: Error) => {
      if (current === mine) current = null;
      if (waiting.size > 0) console.error('daemon: the thread that runs git ended:', err);
      for (const resolve of waiting.values()) resolve({ err, stdout: '', stderr: '' });
      waiting.clear();
    };
    thread.on('message', ({ id, err, stdout, stderr }) => {
      const resolve = waiting.get(id);
      waiting.delete(id);
      resolve?.({ err: err && Object.assign(new Error(err.message), err), stdout, stderr });
    });
    thread.on('error', ended);
    thread.on('exit', () => ended(new Error('it exited')));
    // It never keeps the daemon running.
    thread.unref();
    current = mine;
    return mine;
  };
  return (program, args, options) =>
    new Promise((resolve) => {
      const { thread, waiting } = running();
      const id = nextId++;
      waiting.set(id, resolve);
      thread.postMessage({ id, program, args, options });
    });
}

let runner: RunProgram = runHere;

/** Runs git or gh as the daemon does: from its thread once `runProgramsInThread` was called. */
export const runProgram: RunProgram = (program, args, options) => runner(program, args, options);

/** From here on git and gh are started by a thread of their own (the daemon's start calls it). */
export function runProgramsInThread(): void {
  runner = threadRuns();
}
