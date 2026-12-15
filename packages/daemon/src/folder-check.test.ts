import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isDirectoryWithin, resetSharesDown, SHARE_DOWN_MS } from './folder-check.js';

describe('isDirectoryWithin', () => {
  afterEach(() => resetSharesDown());

  it('asks a share that timed out no more for a while, so it takes no more threads (#584)', async () => {
    let clock = 1000;
    const now = () => clock;
    let asked = 0;
    const hang = () => {
      asked++;
      return new Promise<never>(() => {});
    };
    expect(await isDirectoryWithin('\\\\nas\\work\\a', 10, hang, now)).toBe(false);
    // Another folder on the same share, any case: not asked.
    expect(await isDirectoryWithin('\\\\NAS\\Work\\b', 10, hang, now)).toBe(false);
    expect(asked).toBe(1);
    // A local folder and another share are asked as before.
    const folder = async () => ({ isDirectory: () => true });
    expect(await isDirectoryWithin('C:\\repo', 10, folder, now)).toBe(true);
    expect(await isDirectoryWithin('\\\\nas\\other', 10, folder, now)).toBe(true);
    // Once the while is over it is asked again, and an answer marks it up.
    clock += SHARE_DOWN_MS + 1;
    expect(await isDirectoryWithin('\\\\nas\\work\\b', 10, folder, now)).toBe(true);
  });

  it('says whether the path is a folder', async () => {
    expect(await isDirectoryWithin(os.tmpdir())).toBe(true);
    expect(await isDirectoryWithin(path.join(os.tmpdir(), 'fd no such folder'))).toBe(false);
    expect(await isDirectoryWithin('C:\\x', 1000, async () => ({ isDirectory: () => false }))).toBe(
      false,
    );
  });

  it('gives up on a folder that never answers', async () => {
    const started = Date.now();
    expect(await isDirectoryWithin('\\\\dead\\share', 20, () => new Promise(() => {}))).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('keeps the first answer when the folder answers late', async () => {
    let answer: (s: { isDirectory(): boolean }) => void = () => {};
    const slow = new Promise<{ isDirectory(): boolean }>((resolve) => {
      answer = resolve;
    });
    const asked = isDirectoryWithin('\\\\slow\\share', 10, () => slow);
    expect(await asked).toBe(false);
    answer({ isDirectory: () => true });
    expect(await asked).toBe(false);
  });
});
