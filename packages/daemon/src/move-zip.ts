// The zip a moved project travels in (docs/SPEC.md, Moving to another computer; #687, #688).
// Written and read here, not by a general library: the reader takes only the plain zips the writer
// makes, so what general readers disagree about (two entries of one name, entries that overlap, a
// size said twice, links, comments) is refused, not guessed at. Everything is streamed: a package
// can be gigabytes.
import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw, createInflateRaw } from 'node:zlib';

/** A package that is not one, or is damaged: told to the user as it is. */
export class BadPackage extends Error {}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const LOCAL_BYTES = 30;
const CENTRAL_BYTES = 46;
const END_BYTES = 22;
/** Bit 11: names are UTF-8. The only flag used. */
const UTF8 = 0x0800;
const STORED = 0;
const DEFLATED = 8;
/** 1 January 1980: a package does not say when each file was changed. */
const DOS_DATE = 0x0021;
/** The list of entries is read whole; far more than MAX_MOVE_FILES long names come to. */
const MAX_CENTRAL = 96 * 1024 * 1024;
const MAX_ENTRIES = 65_534;
const MAX_ZIP = 0xffff_fffe;

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
}

/** Counts, hashes, and checks the bytes that go through; stops past `most`. */
class Meter extends Transform {
  size = 0;
  crc = 0;
  readonly #sha = createHash('sha256');
  constructor(
    readonly most: number,
    readonly tooMuch: () => Error,
  ) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.size += chunk.length;
    if (this.size > this.most) {
      done(this.tooMuch());
      return;
    }
    this.crc = crc32(chunk, this.crc);
    this.#sha.update(chunk);
    done(null, chunk);
  }
  digest(): string {
    return this.#sha.digest('hex');
  }
}

async function readAt(file: FileHandle, at: number, length: number): Promise<Buffer> {
  const out = Buffer.alloc(length);
  let have = 0;
  while (have < length) {
    const { bytesRead } = await file.read(out, have, length - have, at + have);
    if (bytesRead === 0) throw new BadPackage('The file is cut short.');
    have += bytesRead;
  }
  return out;
}

async function* bytesOf(file: FileHandle, at: number, length: number): AsyncGenerator<Buffer> {
  for (let done = 0; done < length; ) {
    const part = await readAt(file, at + done, Math.min(256 * 1024, length - done));
    done += part.length;
    yield part;
  }
}

/** Writes entries one after another into a new, empty file. */
export class ZipWriter {
  readonly #file: FileHandle;
  readonly #entries: ZipEntry[] = [];
  #at = 0;

  constructor(file: FileHandle) {
    this.#file = file;
  }

  /** Add one entry from a stream; resolves to its size and SHA-256. */
  async add(
    name: string,
    from: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
    o: { most: number; store?: boolean; signal?: AbortSignal },
  ): Promise<{ size: number; sha256: string }> {
    const nameBytes = Buffer.from(name, 'utf8');
    const method = o.store ? STORED : DEFLATED;
    const offset = this.#at;
    const meter = new Meter(o.most, () => new Error('it is more than a package can hold'));
    // The header is written once the sizes are known; its place is left free until then.
    let at = offset + LOCAL_BYTES + nameBytes.length;
    const start = at;
    const file = this.#file;
    const sink = async (parts: AsyncIterable<Buffer>) => {
      for await (const part of parts) {
        if (at + part.length > MAX_ZIP) throw new Error('it is more than a package can hold');
        for (let done = 0; done < part.length; ) {
          const { bytesWritten } = await file.write(part, done, part.length - done, at + done);
          done += bytesWritten;
        }
        at += part.length;
      }
    };
    const opts = o.signal ? { signal: o.signal } : {};
    if (o.store) await pipeline(from, meter, sink, opts);
    else await pipeline(from, meter, createDeflateRaw(), sink, opts);
    const entry = { name, method, crc: meter.crc, packed: at - start, size: meter.size, offset };
    const head = Buffer.alloc(LOCAL_BYTES);
    head.writeUInt32LE(LOCAL, 0);
    fields(head, 4, entry, nameBytes.length);
    await this.#file.write(Buffer.concat([head, nameBytes]), 0, null, offset);
    this.#entries.push(entry);
    this.#at = at;
    return { size: meter.size, sha256: meter.digest() };
  }

  /** Write the list of entries, which makes the file a zip. Resolves to its size. */
  async end(): Promise<number> {
    if (this.#entries.length > MAX_ENTRIES) throw new Error('it has too many files');
    const list = this.#entries.map((e) => {
      const name = Buffer.from(e.name, 'utf8');
      const head = Buffer.alloc(CENTRAL_BYTES);
      head.writeUInt32LE(CENTRAL, 0);
      head.writeUInt16LE(20, 4);
      fields(head, 6, e, name.length);
      head.writeUInt32LE(e.offset, 42);
      return Buffer.concat([head, name]);
    });
    const central = Buffer.concat(list);
    const end = Buffer.alloc(END_BYTES);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(list.length, 8);
    end.writeUInt16LE(list.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(this.#at, 16);
    const all = Buffer.concat([central, end]);
    if (this.#at + all.length > MAX_ZIP) throw new Error('it is more than a package can hold');
    for (let done = 0; done < all.length; ) {
      done += (await this.#file.write(all, done, all.length - done, this.#at + done)).bytesWritten;
    }
    return this.#at + all.length;
  }
}

/** The part both headers share: version needed, flags, method, time, checksum, sizes, lengths. */
function fields(head: Buffer, at: number, e: ZipEntry, nameLength: number): void {
  head.writeUInt16LE(20, at);
  head.writeUInt16LE(UTF8, at + 2);
  head.writeUInt16LE(e.method, at + 4);
  head.writeUInt16LE(0, at + 6);
  head.writeUInt16LE(DOS_DATE, at + 8);
  head.writeUInt32LE(e.crc, at + 10);
  head.writeUInt32LE(e.packed, at + 14);
  head.writeUInt32LE(e.size, at + 18);
  head.writeUInt16LE(nameLength, at + 22);
  head.writeUInt16LE(0, at + 24);
}

const NOT_OURS = 'This is not a file made by Move to another computer.';

/**
 * Reads a package's entries. Every byte of the file must belong to one entry, in order, with the
 * same facts in both of a zip's headers, and nothing else in it.
 */
export class ZipReader {
  readonly entries: ReadonlyMap<string, ZipEntry>;
  readonly #file: FileHandle;

  private constructor(file: FileHandle, entries: Map<string, ZipEntry>) {
    this.#file = file;
    this.entries = entries;
  }

  static async open(file: FileHandle): Promise<ZipReader> {
    const { size } = await file.stat();
    if (size < END_BYTES || size > MAX_ZIP) throw new BadPackage(NOT_OURS);
    const end = await readAt(file, size - END_BYTES, END_BYTES);
    const count = end.readUInt16LE(10);
    const length = end.readUInt32LE(12);
    const start = end.readUInt32LE(16);
    if (
      end.readUInt32LE(0) !== END ||
      end.readUInt32LE(4) !== 0 ||
      end.readUInt16LE(8) !== count ||
      end.readUInt16LE(20) !== 0 ||
      length > MAX_CENTRAL ||
      start + length + END_BYTES !== size
    ) {
      throw new BadPackage(NOT_OURS);
    }
    const central = await readAt(file, start, length);
    const entries = new Map<string, ZipEntry>();
    let at = 0;
    let next = 0;
    for (let i = 0; i < count; i++) {
      if (at + CENTRAL_BYTES > length || central.readUInt32LE(at) !== CENTRAL) {
        throw new BadPackage(NOT_OURS);
      }
      const nameLength = central.readUInt16LE(at + 28);
      const nameBytes = central.subarray(at + CENTRAL_BYTES, at + CENTRAL_BYTES + nameLength);
      const e: ZipEntry = {
        name: nameBytes.toString('utf8'),
        method: central.readUInt16LE(at + 10),
        crc: central.readUInt32LE(at + 16),
        packed: central.readUInt32LE(at + 20),
        size: central.readUInt32LE(at + 24),
        offset: central.readUInt32LE(at + 42),
      };
      // The header as the writer makes it, with these values: a link (its mode is in the
      // attributes), encryption, extra fields, or a comment all differ from it.
      const same = Buffer.alloc(CENTRAL_BYTES);
      same.writeUInt32LE(CENTRAL, 0);
      same.writeUInt16LE(20, 4);
      fields(same, 6, e, nameLength);
      same.writeUInt32LE(e.offset, 42);
      if (
        !same.equals(central.subarray(at, at + CENTRAL_BYTES)) ||
        nameBytes.length !== nameLength ||
        !Buffer.from(e.name, 'utf8').equals(nameBytes) ||
        (e.method !== STORED && e.method !== DEFLATED) ||
        (e.method === STORED && e.packed !== e.size) ||
        e.offset !== next ||
        entries.has(e.name)
      ) {
        throw new BadPackage('The package is damaged, or was changed after it was made.');
      }
      entries.set(e.name, e);
      next = e.offset + LOCAL_BYTES + nameLength + e.packed;
      at += CENTRAL_BYTES + nameLength;
    }
    if (at !== length || next !== start) {
      throw new BadPackage('The package is damaged, or was changed after it was made.');
    }
    return new ZipReader(file, entries);
  }

  /**
   * Stream one entry into `to`, never more of it than it says it holds. Resolves to its SHA-256;
   * throws when its bytes are not the ones it was made with.
   */
  async read(
    name: string,
    to: (parts: AsyncIterable<Buffer>) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<string> {
    const e = this.entries.get(name);
    if (!e) throw new BadPackage(`The package is missing ${name}.`);
    const damaged = () => new BadPackage(`${name} in the package is damaged or was changed.`);
    const nameBytes = Buffer.from(name, 'utf8');
    const head = await readAt(this.#file, e.offset, LOCAL_BYTES + nameBytes.length);
    const same = Buffer.alloc(LOCAL_BYTES);
    same.writeUInt32LE(LOCAL, 0);
    fields(same, 4, e, nameBytes.length);
    if (!Buffer.concat([same, nameBytes]).equals(head)) throw damaged();
    const meter = new Meter(e.size, damaged);
    const body = bytesOf(this.#file, e.offset + LOCAL_BYTES + nameBytes.length, e.packed);
    const opts = signal ? { signal } : {};
    try {
      if (e.method === STORED) await pipeline(body, meter, to, opts);
      else await pipeline(body, createInflateRaw(), meter, to, opts);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (code.startsWith('Z_') || code === 'ERR_TRAILING_JUNK_AFTER_STREAM_END') throw damaged();
      throw err;
    }
    if (meter.size !== e.size || meter.crc !== e.crc) throw damaged();
    return meter.digest();
  }

  /** One small entry whole. */
  async text(name: string, most: number): Promise<{ bytes: Buffer; sha256: string }> {
    if ((this.entries.get(name)?.size ?? 0) > most) throw new BadPackage(`${name} is too large.`);
    const parts: Buffer[] = [];
    const sha256 = await this.read(name, async (from) => {
      for await (const p of from) parts.push(p);
    });
    return { bytes: Buffer.concat(parts), sha256 };
  }
}
