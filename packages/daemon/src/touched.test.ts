import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_TOUCHED } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { editsInside, editsInsideWithin } from './permissions.js';
import {
  addTouched,
  RealPathTimeout,
  readings,
  realPathWithin,
  touchedFileWithin,
} from './touched.js';

const root = path.resolve('C:\\Users\\Jane Doe\\.flights\\shop\\api');
const post = (tool_name: string, tool_input?: Record<string, unknown>) =>
  ({ hook_event_name: 'PostToolUse', tool_name, tool_input }) as never;

describe('touchedFile', () => {
  it('takes the path an edit tool wrote, relative to the worktree', async () => {
    expect(
      await touchedFileWithin(
        root,
        post('Edit', { file_path: path.join(root, 'src', 'refund.ts') }),
      ),
    ).toBe('src/refund.ts');
    expect(
      await touchedFileWithin(root, post('Write', { file_path: path.join('docs', 'Refunds.md') })),
    ).toBe('docs/Refunds.md');
    expect(
      await touchedFileWithin(
        root,
        post('NotebookEdit', { notebook_path: path.join(root, 'nb', 'a b.ipynb') }),
      ),
    ).toBe('nb/a b.ipynb');
  });

  // Windows spells one file several ways; the worktree's own files must be known in each, since
  // ownership in a mission is checked on the same path (ownership.ts).
  it.runIf(process.platform === 'win32')(
    'knows a worktree file by its other spellings',
    async () => {
      const file = path.join(root, 'src', 'refund.ts');
      const spellings = [
        `\\\\?\\${file}`,
        `//?/${file.replaceAll('\\', '/')}`,
        // The device form opens the same file (#473).
        `\\\\.\\${file}`,
        `//./${file.replaceAll('\\', '/')}`,
        // Git Bash: /c/Users/... for C:\Users\...
        `/${file[0]?.toLowerCase()}${file.slice(2).replaceAll('\\', '/')}`,
        file.toUpperCase(),
      ];
      for (const spelled of spellings) {
        expect([
          spelled,
          await touchedFileWithin(root, post('Edit', { file_path: spelled })),
        ]).toEqual([spelled, spelled === file.toUpperCase() ? 'SRC/REFUND.TS' : 'src/refund.ts']);
      }
      // The same spellings of a file somewhere else are still outside.
      expect(
        await touchedFileWithin(root, post('Edit', { file_path: '\\\\?\\D:\\elsewhere\\a.ts' })),
      ).toBeNull();
      expect(
        await touchedFileWithin(root, post('Edit', { file_path: '/d/elsewhere/a.ts' })),
      ).toBeNull();
      expect(
        await touchedFileWithin(
          root,
          post('Edit', { file_path: '\\\\?\\UNC\\server\\share\\a.ts' }),
        ),
      ).toBeNull();
      expect(readings('\\\\.\\UNC\\server\\share\\a.ts')).toEqual(['\\\\server\\share\\a.ts']);
      expect(readings('\\\\.\\D:\\elsewhere\\a.ts')).toEqual(['D:\\elsewhere\\a.ts']);
      // A share's own files, named the long way. The share is not there, and says so at once (a
      // share that is slow to say so is a timeout, which the tests below cover): as written.
      const share = '\\\\server\\share\\shop';
      const gone = (p: string) =>
        realPathWithin(p, 1000, () =>
          Promise.reject(Object.assign(new Error('network path not found'), { code: 'UNKNOWN' })),
        );
      expect(
        await touchedFileWithin(
          share,
          post('Edit', { file_path: '\\\\?\\UNC\\server\\share\\shop\\a.ts' }),
          gone,
        ),
      ).toBe('a.ts');
    },
  );

  it('ignores other tools, other events, and files outside the worktree', async () => {
    expect(
      await touchedFileWithin(root, post('Read', { file_path: path.join(root, 'a.ts') })),
    ).toBeNull();
    expect(
      await touchedFileWithin(root, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: path.join(root, 'a.ts') },
      } as never),
    ).toBeNull();
    expect(
      await touchedFileWithin(root, post('Edit', { file_path: path.join(root, '..', 'other.ts') })),
    ).toBeNull();
    expect(
      await touchedFileWithin(root, post('Edit', { file_path: 'D:\\elsewhere\\a.ts' })),
    ).toBeNull();
    expect(await touchedFileWithin(root, post('Edit', { file_path: root }))).toBeNull();
    expect(await touchedFileWithin(root, post('Edit'))).toBeNull();
  });
});

describe('a junction in the worktree (#232)', () => {
  let tmp: string;
  let wt: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'fd-touched-'));
    wt = path.join(tmp, 'wt');
    mkdirSync(path.join(wt, 'src'), { recursive: true });
    mkdirSync(path.join(wt, '.git'));
    mkdirSync(path.join(tmp, 'elsewhere'));
    symlinkSync(path.join(tmp, 'elsewhere'), path.join(wt, 'out'), 'junction');
    symlinkSync(path.join(wt, 'src'), path.join(wt, 'in'), 'junction');
    symlinkSync(path.join(wt, '.git'), path.join(wt, 'g'), 'junction');
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('is followed: out of the worktree is outside, within it is the real file', async () => {
    const edit = (...parts: string[]) => post('Edit', { file_path: path.join(wt, ...parts) });
    expect(await touchedFileWithin(wt, edit('out', 'a.ts'))).toBeNull();
    expect(await touchedFileWithin(wt, edit('out', 'new', 'a.ts'))).toBeNull();
    expect(await touchedFileWithin(wt, edit('in', 'a.ts'))).toBe('src/a.ts');
    expect(await touchedFileWithin(wt, edit('src', 'new', 'b.ts'))).toBe('src/new/b.ts');
    expect(editsInside(wt, { file_path: path.join(wt, 'out', 'a.ts') })).toBe(false);
    expect(editsInside(wt, { file_path: path.join(wt, 'g', 'config') })).toBe(false);
    expect(editsInside(wt, { file_path: path.join(wt, 'in', 'a.ts') })).toBe(true);
    expect(editsInside(wt, { file_path: path.join(wt, 'src', 'a.ts') })).toBe(true);
    // The same answers off the event loop, as a permission request reads them (#549).
    for (const [parts, inside] of [
      [['out', 'a.ts'], false],
      [['g', 'config'], false],
      [['in', 'a.ts'], true],
      [['src', 'a.ts'], true],
    ] as const) {
      expect(
        await editsInsideWithin(wt, { file_path: path.join(wt, ...parts) }),
        parts.join('/'),
      ).toBe(inside);
    }
  });

  it('is followed the same off the event loop (#432)', async () => {
    const edit = (...parts: string[]) => post('Edit', { file_path: path.join(wt, ...parts) });
    expect(await touchedFileWithin(wt, edit('out', 'a.ts'))).toBeNull();
    expect(await touchedFileWithin(wt, edit('out', 'new', 'a.ts'))).toBeNull();
    expect(await touchedFileWithin(wt, edit('in', 'a.ts'))).toBe('src/a.ts');
    expect(await touchedFileWithin(wt, edit('src', 'new', 'b.ts'))).toBe('src/new/b.ts');
  });
});

describe('a real path that does not answer (#432)', () => {
  const never = () => new Promise<string>(() => {});

  it('gives up after its time with a RealPathTimeout', async () => {
    await expect(realPathWithin('D:\\share\\x.ts', 20, never)).rejects.toBeInstanceOf(
      RealPathTimeout,
    );
  });

  it('is left out of the touched list, which is a record, not a guard', async () => {
    const real = (p: string) => realPathWithin(p, 20, never);
    const edit = post('Edit', { file_path: path.join('D:', 'wt', 'a.ts') });
    expect(await touchedFileWithin(path.join('D:', 'wt'), edit, real)).toBeNull();
  });
});

describe('addTouched', () => {
  it('adds a new file once, ignoring case, and stops at the cap', () => {
    expect(addTouched(['a.ts'], 'b.ts')).toEqual(['a.ts', 'b.ts']);
    expect(addTouched(['src/A.ts'], 'src/a.ts')).toBeNull();
    const full = Array.from({ length: MAX_TOUCHED }, (_, i) => `f${i}`);
    expect(addTouched(full, 'new')).toBeNull();
  });
});
