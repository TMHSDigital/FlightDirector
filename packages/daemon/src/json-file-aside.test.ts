// A bad file that cannot be kept aside is never saved over (#602): the one guard between a locked
// or read-only corrupt file and the next save destroying what the user had. The rename that keeps
// it aside is made to fail here (as antivirus or a second instance holding the file would), and
// only that rename: the atomic writes of the stores still work.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let refuseAside = true;
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (refuseAside && String(to).includes('.corrupt-')) {
        throw Object.assign(new Error('the file is held'), { code: 'EPERM' });
      }
      return real.rename(from, to);
    },
  };
});

const { keepAside } = await import('./json-file.js');
const { SettingsStore } = await import('./layouts.js');
const { ResumeLog } = await import('./resume.js');

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd aside '));
  refuseAside = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('a bad file that cannot be kept aside (#602)', () => {
  it('keepAside says so when the rename fails, and counts a file already gone as kept', async () => {
    const file = path.join(dir, 'settings.json');
    await writeFile(file, '{ not json');
    expect(await keepAside(file, 'not valid JSON')).toBe(false);
    expect(await readFile(file, 'utf8')).toBe('{ not json');
    refuseAside = false;
    expect(await keepAside(path.join(dir, 'gone.json'), 'not valid JSON')).toBe(true);
  });

  it('a store refuses to read it, and its bytes are left as they were', async () => {
    const file = path.join(dir, 'settings.json');
    for (const bad of ['{ not json', JSON.stringify({ terminalFontSize: 'huge' })]) {
      await writeFile(file, bad);
      const store = new SettingsStore(file);
      await expect(store.get()).rejects.toThrow(/could not be kept aside/);
      expect(await readFile(file, 'utf8')).toBe(bad);
    }
  });

  it('flights.json is neither read nor saved over, for bad JSON or dropped records', async () => {
    const file = path.join(dir, 'flights.json');
    for (const bad of ['[ not json', JSON.stringify([{ id: 'not a flight record' }])]) {
      await writeFile(file, bad);
      const log = await ResumeLog.open(file);
      expect(log.unsaved()).toBe(true);
      expect(log.pending()).toEqual([]);
      expect(await readFile(file, 'utf8')).toBe(bad);
    }
  });
});
