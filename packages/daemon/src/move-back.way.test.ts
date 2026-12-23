// What may be written where, when moved work is brought back (#690): on plain folders, with no git.
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { movePathKey } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inTheWay, runningIn } from './move-back.js';

let root = '';
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fd way ')));
});
afterEach(() => rm(root, { recursive: true, force: true }));
const put = async (rel: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), rel);
};
const way = (rel: string, ...goes: string[]) => inTheWay(root, rel, new Set(goes.map(movePathKey)));

describe('what is in the way (#690)', () => {
  it('lets a file go where nothing is, or where the switch takes everything away', async () => {
    await put('dir/a.txt');
    await put('dir/sub/b.txt');
    expect(await way('new/deep/x.txt')).toBeNull();
    expect(await way('dir/x.txt')).toBeNull();
    expect(await way('dir', 'dir/a.txt', 'dir/sub/b.txt')).toBeNull();
    expect(await way('DIR/A.txt', 'dir/a.txt')).toBeNull();
  });

  it('stops for one file more in a folder that would become a file', async () => {
    await put('dir/a.txt');
    await put('dir/sub/only.log');
    expect(await way('dir', 'dir/a.txt')).toBe('dir/sub/only.log is in the way of dir');
    await mkdir(path.join(root, 'empty/inner'), { recursive: true });
    expect(await way('empty')).toMatch(/inner is in the way of empty/);
  });

  it('stops for a file that would become a folder, unless the switch takes it away', async () => {
    await put('.env');
    expect(await way('.env/x.txt')).toBe('.env is in the way of .env/x.txt');
    expect(await way('.env/x.txt', '.env')).toBeNull();
  });

  it('follows no link, on the way or in a folder', async () => {
    await mkdir(path.join(root, 'outside'));
    await mkdir(path.join(root, 'in'));
    await symlink(path.join(root, 'outside'), path.join(root, 'in/link'), 'junction');
    expect(await way('in/link/x.txt')).toMatch(/behind a link/);
    expect(await way('in')).toBe('in/link is in the way of in');
  });

  it('stays out of other repositories, also ones with no working folder', async () => {
    await put('inner/.git');
    await put('store/HEAD');
    await mkdir(path.join(root, 'store/objects'));
    await mkdir(path.join(root, 'store/refs'));
    expect(await way('inner/x.txt')).toMatch(/another repository/);
    expect(await way('store/hooks/post-commit')).toMatch(/another repository/);
  });

  it('finds a flight that runs here by another way to the folder', async () => {
    await mkdir(path.join(root, 'project'));
    const link = path.join(root, 'by link');
    await symlink(path.join(root, 'project'), link, 'junction');
    const flights = [
      { cwd: link, name: 'api', exit: null },
      { cwd: link, name: 'over', exit: { code: 0 } },
      { cwd: root, name: 'above', exit: null },
    ];
    const registry = { list: () => flights as never };
    expect(await runningIn(registry, path.join(root, 'project'))).toEqual(['api']);
  });
});
