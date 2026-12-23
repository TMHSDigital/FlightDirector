import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActsLog } from './app-acts-log.js';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd acts log '));
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const line = (at: number) => ({ at, app: 'Helper', text: 'stopped api' });

it('keeps the last lines over a restart, without one that was cut off', async () => {
  const file = path.join(dir, 'acts.jsonl');
  const log = new ActsLog(file);
  for (let i = 0; i < 520; i++) log.add(line(i));
  expect((await log.last()).map((l) => l.at).slice(0, 2)).toEqual([519, 518]);
  await writeFile(file, `${await readFile(file, 'utf8')}{"at":5`);
  const again = await new ActsLog(file).last();
  expect([again.length, again[0]?.at, again.at(-1)?.at]).toEqual([500, 519, 20]);
});

it('says so when its file cannot be read, and still lists what happens', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const file = path.join(dir, 'acts.jsonl');
  await mkdir(file);
  const log = new ActsLog(file);
  log.add(line(1));
  const all = await log.last();
  expect(all.map((l) => l.text)).toEqual([
    'stopped api',
    'The saved list could not be read, so this one starts here',
  ]);
});
