import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppHost } from './app-host.js';

const APP = `${'A'.repeat(21)}Q`;
const KEY = `${'k'.repeat(42)}A`;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const setup = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fd app host '));
  dirs.push(dir);
  const file = path.join(dir, 'app-keys.json');
  const state = { available: true };
  const shown: (string | null)[] = [];
  const flip = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
  const host = createAppHost({
    file,
    show: (flight) => shown.push(flight),
    protector: {
      isAsyncEncryptionAvailable: async () => state.available,
      encryptStringAsync: async (text) => flip(Buffer.from(text)),
      decryptStringAsync: async (bytes) => ({ result: flip(bytes).toString() }),
    },
  });
  const ask = async (request: object) =>
    JSON.parse((await host(JSON.stringify({ type: 'app-host', id: 3, ...request }))) ?? 'null');
  return { file, state, shown, host, ask };
};

describe('connected apps in Electron main (#691)', () => {
  it('shows a flight, or the board as it is, and nothing that is no flight id', async () => {
    const { shown, host, ask } = setup();
    expect(await ask({ do: 'show', flight: 'f1' })).toMatchObject({ ok: true });
    await ask({ do: 'show', flight: null });
    expect(await host('{"type":"app-host","id":1,"do":"show","flight":"../x"}')).toBeNull();
    expect(shown).toEqual(['f1', null]);
  });

  it('keeps keys protected, gives them back, and forgets them', async () => {
    const { file, ask } = setup();
    expect(await ask({ do: 'keys' })).toMatchObject({ id: 3, ok: true, keys: {} });
    expect(await ask({ do: 'keep', app: APP, key: KEY })).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).not.toContain(KEY);
    expect((await ask({ do: 'keys' })).keys).toEqual({ [APP]: KEY });
    await ask({ do: 'forget', app: APP });
    expect((await ask({ do: 'keys' })).keys).toEqual({});
    expect(readFileSync(file, 'utf8')).toBe('{}');
  });

  it('keeps nothing without protected storage, and does not write over a damaged file', async () => {
    const { file, state, ask } = setup();
    state.available = false;
    expect((await ask({ do: 'keep', app: APP, key: KEY })).ok).toBe(false);
    expect((await ask({ do: 'keys' })).ok).toBe(false);
    state.available = true;
    writeFileSync(file, '{ damaged');
    expect((await ask({ do: 'keep', app: APP, key: KEY })).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('{ damaged');
  });

  it('leaves other lines to window control', async () => {
    const { host } = setup();
    expect(
      await host('{"type":"window-request","id":1,"tool":"window_look","args":{}}'),
    ).toBeNull();
    expect(await host('not json')).toBeNull();
  });
});
