import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  type ProgramResult,
  type RunAnswer,
  type RunRequest,
  runHere,
  serveRuns,
  threadRuns,
} from './program-thread.js';

function fakeThread() {
  const events = new EventEmitter();
  const sent: unknown[] = [];
  const thread = {
    on: (event: string, listener: (...args: never[]) => void) =>
      events.on(event, listener as (...args: unknown[]) => void),
    postMessage: (message: unknown) => void sent.push(message),
    unref: vi.fn(),
  };
  return { events, sent, thread };
}

const OPTIONS = { env: {}, timeout: 5000 };

/** A thread whose two ends are joined here, each message cloned as between real threads. */
function joined(run: Parameters<typeof serveRuns>[1]) {
  const main = fakeThread();
  const worker = fakeThread();
  main.thread.postMessage = (m) => void worker.events.emit('message', structuredClone(m));
  worker.thread.postMessage = (m) => void main.events.emit('message', structuredClone(m));
  serveRuns(worker.thread, run);
  return threadRuns(() => main.thread);
}

describe('threadRuns (#568)', () => {
  it('starts one thread, which never keeps the daemon running, and matches answers to runs', async () => {
    const { events, sent, thread } = fakeThread();
    const start = vi.fn(() => thread);
    const run = threadRuns(start);
    expect(start).not.toHaveBeenCalled();
    const a = run('git', ['status'], OPTIONS);
    const b = run('gh', ['--version'], OPTIONS);
    expect(start).toHaveBeenCalledTimes(1);
    expect(thread.unref).toHaveBeenCalled();
    expect(sent).toEqual([
      { id: 1, program: 'git', args: ['status'], options: OPTIONS },
      { id: 2, program: 'gh', args: ['--version'], options: OPTIONS },
    ] satisfies RunRequest[]);
    events.emit('message', { id: 2, err: null, stdout: 'two', stderr: '' } satisfies RunAnswer);
    events.emit('message', { id: 1, err: null, stdout: 'one', stderr: '' } satisfies RunAnswer);
    expect([(await a).stdout, (await b).stdout]).toEqual(['one', 'two']);
  });

  it('keeps what callers read of a failure: its message, code, and signal', async () => {
    const failed = Object.assign(new Error('Command failed: git x'), {
      code: 128,
      signal: null,
      killed: false,
      cmd: 'git x',
    }) as unknown as ProgramResult['err'];
    const run = joined(async () => ({ err: failed, stdout: 'out', stderr: 'fatal: no' }));
    const { err, stdout, stderr } = await run('git', ['x'], OPTIONS);
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({ message: 'Command failed: git x', code: 128, cmd: 'git x' });
    expect([stdout, stderr]).toEqual(['out', 'fatal: no']);
  });

  it('ends its runs when the thread fails, and starts a new one for the next', async () => {
    const threads = [fakeThread(), fakeThread()];
    const start = vi.fn(() => (threads[start.mock.calls.length - 1] ?? fakeThread()).thread);
    const run = threadRuns(start);
    const lost = run('git', ['status'], OPTIONS);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    threads[0]?.events.emit('error', new Error('broke'));
    threads[0]?.events.emit('exit');
    expect((await lost).err?.message).toBe('broke');
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
    void run('git', ['log'], OPTIONS);
    expect(threads[1]?.sent).toMatchObject([{ id: 2, args: ['log'] }]);
  });
});

describe('runHere', () => {
  it('answers with git output, a failure, and one that cannot be tried, never rejecting', async () => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
    );
    const good = await runHere('git', ['--version'], { env, timeout: 15_000 });
    expect([good.err, good.stdout]).toEqual([null, expect.stringMatching(/^git version/)]);
    const bad = await runHere('git', ['no-such-command'], { env, timeout: 15_000 });
    expect(bad.err?.code).toBe(1);
    expect((await runHere('git', ['a\0b'], { env, timeout: 15_000 })).err).toBeInstanceOf(Error);
  });
});
