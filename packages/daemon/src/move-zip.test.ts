import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipReader, ZipWriter } from './move-zip.js';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'fd zip '));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const zip = () => path.join(dir, 'a.zip');
async function write(entries: Record<string, Buffer>, store: string[] = []): Promise<void> {
  const file = await open(zip(), 'w');
  const w = new ZipWriter(file);
  for (const [name, bytes] of Object.entries(entries)) {
    await w.add(name, [bytes], { most: 1e9, store: store.includes(name) });
  }
  await w.end();
  await file.close();
}
async function readAll(): Promise<Record<string, string>> {
  const file = await open(zip(), 'r');
  try {
    const r = await ZipReader.open(file);
    const out: Record<string, string> = {};
    for (const name of r.entries.keys()) out[name] = (await r.text(name, 1e9)).bytes.toString();
    return out;
  } finally {
    await file.close();
  }
}
/** Change the file's bytes, then read it all. */
async function broken(change: (b: Buffer) => Buffer): Promise<unknown> {
  await writeFile(zip(), change(await readFile(zip())));
  return readAll();
}

describe('the package zip', () => {
  it('reads back what it wrote, stored and packed, empty and with non-ASCII names', async () => {
    const files = { 'a.txt': 'hello '.repeat(5000), 'files/ü ø.md': 'x', 'files/empty': '' };
    await write(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])), [
      'files/ü ø.md',
    ]);
    expect(await readAll()).toEqual(files);
  });

  it('refuses any one changed byte, wherever it is', async () => {
    await write({ 'a.txt': Buffer.from('some text here'), b: Buffer.from('more') }, ['b']);
    const good = await readFile(zip());
    for (let i = 0; i < good.length; i++) {
      const bad = Buffer.from(good);
      bad[i] = (bad[i] as number) ^ 0x41;
      await writeFile(zip(), bad);
      await expect(readAll(), `byte ${i}`).rejects.toThrow();
    }
  });

  it('refuses a cut, a longer, and an empty file, and one that is no zip', async () => {
    await write({ a: Buffer.from('1234567890') });
    const good = await readFile(zip());
    for (const bytes of [
      good.subarray(0, good.length - 1),
      good.subarray(1),
      Buffer.concat([good, Buffer.from('x')]),
      Buffer.concat([Buffer.from('MZ'), good]),
      Buffer.alloc(0),
      Buffer.from('not a zip at all, but long enough'),
    ]) {
      await writeFile(zip(), bytes);
      await expect(readAll()).rejects.toThrow(/not a file made by|damaged/);
    }
  });

  it('stops at the size an entry says, however much is packed in it', async () => {
    await write({ a: Buffer.alloc(100) });
    const bomb = deflateRawSync(Buffer.alloc(50_000_000));
    // The same headers, but the packed bytes unpack to 50 MB.
    await expect(
      broken((b) => {
        const old = b.readUInt32LE(18);
        const head = Buffer.from(b.subarray(0, 31));
        head.writeUInt32LE(bomb.length, 18);
        const tail = Buffer.from(b.subarray(31 + old));
        tail.writeUInt32LE(bomb.length, 20);
        tail.writeUInt32LE(31 + bomb.length, tail.length - 6);
        return Buffer.concat([head, bomb, tail]);
      }),
    ).rejects.toThrow(/damaged or was changed/);
  });

  it('refuses a link, an encrypted entry, and two entries of one name', async () => {
    await write({ aa: Buffer.from('1'), ab: Buffer.from('2') });
    const good = await readFile(zip());
    const central = good.readUInt32LE(good.length - 6);
    const change = async (f: (b: Buffer) => void) => {
      const b = Buffer.from(good);
      f(b);
      await writeFile(zip(), b);
      await expect(readAll()).rejects.toThrow(/damaged/);
    };
    await change((b) => b.writeUInt32LE((0o120777 << 16) >>> 0, central + 38));
    await change((b) => b.writeUInt16LE(0x0801, central + 8));
    const second = central + 46 + 2;
    await change((b) => b.write('aa', second + 46));
  });

  it('never writes more of an entry than it may hold', async () => {
    const file = await open(zip(), 'w');
    const w = new ZipWriter(file);
    await expect(w.add('a', [Buffer.alloc(11)], { most: 10 })).rejects.toThrow(/more than/);
    await file.close();
  });
});
