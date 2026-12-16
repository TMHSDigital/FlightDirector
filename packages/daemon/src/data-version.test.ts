import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkDataVersion, DATA_VERSION_FILE, newerThan, parseVersion } from './data-version.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd data version '));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const recorded = async () =>
  JSON.parse(await readFile(path.join(dir, DATA_VERSION_FILE), 'utf8')).version;

describe('the data folder version (#621)', () => {
  it('reads versions and compares them part by part', () => {
    expect(parseVersion('1.19.0')).toEqual([1, 19, 0]);
    expect(parseVersion('1.19')).toBeNull();
    expect(parseVersion('1.19.0-beta')).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
    expect(newerThan([1, 20, 0], [1, 9, 9])).toBe(true);
    expect(newerThan([1, 9, 9], [1, 20, 0])).toBe(false);
    expect(newerThan([1, 19, 0], [1, 19, 0])).toBe(false);
  });

  it('records this version in a new folder or after an older one, and copies nothing', async () => {
    expect(await checkDataVersion(dir, '1.20.0')).toBeNull();
    expect(await recorded()).toBe('1.20.0');
    await writeFile(path.join(dir, DATA_VERSION_FILE), '{"version":"1.19.0"}');
    expect(await checkDataVersion(dir, '1.20.0')).toBeNull();
    expect(await recorded()).toBe('1.20.0');
    expect((await readdir(dir)).filter((n) => n.startsWith('newer-'))).toEqual([]);
  });

  it('copies every JSON document aside once when a newer version used the data last', async () => {
    await writeFile(path.join(dir, DATA_VERSION_FILE), '{"version":"1.21.3"}');
    await writeFile(path.join(dir, 'settings.json'), '{"futureSetting":true}');
    await writeFile(path.join(dir, 'missions.json'), '[{"pausedAt":1}]');
    await writeFile(path.join(dir, 'assistant-log.jsonl'), '{}\n');
    const kept = await checkDataVersion(dir, '1.20.0');
    expect(kept).toBe(path.join(dir, 'newer-1.21.3'));
    expect((await readdir(kept as string)).sort()).toEqual(['missions.json', 'settings.json']);
    expect(await readFile(path.join(kept as string, 'settings.json'), 'utf8')).toBe(
      '{"futureSetting":true}',
    );
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('newer-1.21.3'));
    // This version is recorded now, so the next start copies nothing over the kept copy.
    expect(await recorded()).toBe('1.20.0');
    await writeFile(path.join(dir, 'settings.json'), '{}');
    expect(await checkDataVersion(dir, '1.20.0')).toBeNull();
    expect(await readFile(path.join(kept as string, 'settings.json'), 'utf8')).toBe(
      '{"futureSetting":true}',
    );
  });

  it('does nothing without a version of its own, as in a test daemon', async () => {
    expect(await checkDataVersion(dir, undefined)).toBeNull();
    expect(existsSync(path.join(dir, DATA_VERSION_FILE))).toBe(false);
  });
});
