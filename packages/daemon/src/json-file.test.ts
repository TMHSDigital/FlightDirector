import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonFileWriter, type Rename, readIfExists, writeFlushed } from './json-file.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd json file '));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('JsonFileWriter', () => {
  it('ends overlapping writes with the last value on disk and no temp file left', async () => {
    const file = path.join(dir, 'data.json');
    const writer = new JsonFileWriter(file);
    await Promise.all([writer.write({ n: 1 }), writer.write({ n: 2 }), writer.write({ n: 3 })]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ n: 3 });
    expect(await readdir(dir)).toEqual(['data.json']);
  });

  it('writes only the newest of the writes waiting behind one in progress', async () => {
    const file = path.join(dir, 'data.json');
    const written: unknown[] = [];
    let renaming = () => {};
    const inProgress = new Promise<void>((r) => {
      renaming = r;
    });
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const writer = new JsonFileWriter(file, async (from, to) => {
      written.push(JSON.parse(await readFile(from, 'utf8')));
      renaming();
      await gate;
      await rename(from, to);
    });
    const first = writer.write({ n: 1 });
    await inProgress;
    const waiting = [writer.write({ n: 2 }), writer.write({ n: 3 }), writer.write({ n: 4 })];
    release();
    await Promise.all([first, ...waiting]);
    expect(written).toEqual([{ n: 1 }, { n: 4 }]);
    // A write after those starts a new one.
    await writer.write({ n: 5 });
    expect(written.at(-1)).toEqual({ n: 5 });
  });

  it('rejects a failing write without breaking the writes after it', async () => {
    const sub = path.join(dir, 'later');
    const file = path.join(sub, 'data.json');
    const writer = new JsonFileWriter(file);
    // The folder does not exist yet, so this write fails.
    await expect(writer.write({ n: 1 })).rejects.toThrow();
    await expect(writer.settled()).resolves.toBeUndefined();
    await mkdir(sub);
    await writer.write({ n: 2 });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ n: 2 });
  });
});

describe('writeFlushed', () => {
  it('flushes the text to the disk before closing the file', async () => {
    const calls: string[] = [];
    await writeFlushed('C:\\data\\x.json.tmp', '{}', async (file, flags) => {
      calls.push(`open ${file} ${flags}`);
      return {
        writeFile: async (text) => void calls.push(`write ${text}`),
        sync: async () => void calls.push('sync'),
        close: async () => void calls.push('close'),
      };
    });
    expect(calls).toEqual(['open C:\\data\\x.json.tmp w', 'write {}', 'sync', 'close']);
  });

  it('closes the file when the write fails, and writes a real file', async () => {
    let closed = false;
    const failing = writeFlushed('x', '{}', async () => ({
      writeFile: async () => {
        throw new Error('disk full');
      },
      sync: async () => {},
      close: async () => {
        closed = true;
      },
    }));
    await expect(failing).rejects.toThrow('disk full');
    expect(closed).toBe(true);

    const file = path.join(dir, 'real.json');
    await writeFlushed(file, '{"n":1}');
    expect(await readFile(file, 'utf8')).toBe('{"n":1}');
  });
});

describe('JsonFileWriter on a busy file', () => {
  /** A rename that fails with `codes` in turn, then renames for real. Counts its calls. */
  function failing(...codes: string[]) {
    const calls = { n: 0 };
    const move: Rename = async (from, to) => {
      const code = codes[calls.n++];
      if (code) throw Object.assign(new Error(code), { code });
      await rename(from, to);
    };
    return { move, calls };
  }

  it('tries the rename again while Windows reports the target busy', async () => {
    const file = path.join(dir, 'data.json');
    const { move, calls } = failing('EBUSY', 'EBUSY');
    await new JsonFileWriter(file, move).write({ n: 1 });
    expect(calls.n).toBe(3);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ n: 1 });
  });

  it('gives up after five busy tries, and at once on any other error', async () => {
    const file = path.join(dir, 'data.json');
    const busy = failing(...Array(10).fill('EPERM'));
    await expect(new JsonFileWriter(file, busy.move).write({ n: 1 })).rejects.toThrow('EPERM');
    expect(busy.calls.n).toBe(5);
    const missing = failing('ENOENT');
    await expect(new JsonFileWriter(file, missing.move).write({ n: 1 })).rejects.toThrow('ENOENT');
    expect(missing.calls.n).toBe(1);
  });
});

describe('readIfExists', () => {
  it('strips a leading UTF-8 BOM', async () => {
    const file = path.join(dir, 'data.json');
    await writeFile(file, '\uFEFF{"n":1}');
    expect(await readIfExists(file)).toBe('{"n":1}');
  });
});
