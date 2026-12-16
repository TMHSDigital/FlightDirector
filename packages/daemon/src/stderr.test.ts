import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { flushStderr, type QueuedWriter, queueStderr, type StderrLike } from './stderr.js';

class FakeOut implements QueuedWriter {
  written: string[] = [];
  writableLength = 0;
  write(chunk: string | Uint8Array, done?: (err?: Error | null) => void): boolean {
    this.written.push(String(chunk));
    done?.(null);
    return true;
  }
  once(): void {}
}

describe('the daemon stderr queue (#568)', () => {
  it('passes lines on in order, with their callbacks', () => {
    const stderr: StderrLike = { write: () => true };
    const out = new FakeOut();
    queueStderr(stderr, out);
    const done: string[] = [];
    stderr.write('a\n');
    stderr.write('b\n', 'utf8', () => done.push('b'));
    expect(out.written).toEqual(['a\n', 'b\n']);
    expect(done).toEqual(['b']);
  });

  it('drops lines past the cap, says how many once it drains, and never strands a callback', () => {
    const stderr: StderrLike = { write: () => true };
    const out = new FakeOut();
    queueStderr(stderr, out, 100);
    out.writableLength = 100;
    let called = false;
    expect(stderr.write('lost 1\n')).toBe(false);
    stderr.write('lost 2\n', () => {
      called = true;
    });
    expect(called).toBe(true);
    out.writableLength = 0;
    stderr.write('back\n');
    expect(out.written).toEqual([
      'daemon: 2 log lines were dropped while daemon.log was not being read\n',
      'back\n',
    ]);
  });

  it('flushes, or gives up after its time', async () => {
    let held: (() => void) | undefined;
    const stuck: StderrLike = {
      write: (_chunk, ...rest) => {
        held = rest.find((r): r is () => void => typeof r === 'function');
        return false;
      },
    };
    const start = Date.now();
    await flushStderr(50, stuck);
    expect(Date.now() - start).toBeGreaterThanOrEqual(40);
    expect(held).toBeTypeOf('function');
  });

  it('keeps the loop running while the reader of a piped stderr pauses', async () => {
    // A child that logs steadily to a piped stderr, after unblockStderr; the parent stops reading.
    const child = path.join(import.meta.dirname, 'stderr.fixture.mjs');
    const worst = await new Promise<number>((resolve, reject) => {
      const c = spawn(process.execPath, [child], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      c.stdout.on('data', (d) => {
        out += String(d);
      });
      c.stderr.on('data', () => {});
      setTimeout(() => {
        c.stderr.pause();
        setTimeout(() => c.stderr.resume(), 1500);
      }, 200);
      c.on('error', reject);
      c.on('close', () => resolve(Number(out.trim())));
    });
    expect(worst).toBeLessThan(500);
  }, 20_000);
});
