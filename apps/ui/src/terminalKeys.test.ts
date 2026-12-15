import { describe, expect, it } from 'vitest';
import {
  cellColumns,
  clipboardAction,
  droppedPaths,
  fileLinkList,
  fileLinkTarget,
  GITHUB_LINK,
  type KeyEventLike,
  pasteText,
  pathMentions,
  shortcutKey,
} from './terminalKeys';

describe('droppedPaths (#302)', () => {
  it('types each path, quoting one with a space or a character a shell reads', () => {
    expect(droppedPaths(['C:\\logs\\run.log'])).toBe('C:\\logs\\run.log');
    expect(droppedPaths(['C:\\My Shots\\a.png', 'D:\\x&y.txt', 'E:\\plain.txt'])).toBe(
      '"C:\\My Shots\\a.png" "D:\\x&y.txt" E:\\plain.txt',
    );
  });

  it('leaves out a file with no path', () => {
    expect(droppedPaths(['', 'C:\\a.txt'])).toBe('C:\\a.txt');
    expect(droppedPaths([''])).toBe('');
  });
});

describe('GITHUB_LINK', () => {
  const find = (text: string) => text.match(GITHUB_LINK)?.[0] ?? null;

  it('finds a GitHub link without the punctuation after it', () => {
    expect(find('PR: https://github.com/acme/api/pull/42.')).toBe(
      'https://github.com/acme/api/pull/42',
    );
    expect(find('(see https://github.com/acme/api/issues/7)')).toBe(
      'https://github.com/acme/api/issues/7',
    );
  });

  it('ignores other sites and plain http', () => {
    expect(find('https://example.com/x')).toBeNull();
    expect(find('http://github.com/acme/api')).toBeNull();
    expect(find('https://github.com.evil.io/x')).toBeNull();
  });
});

const key = (over: Partial<KeyEventLike>): KeyEventLike => ({
  type: 'keydown',
  key: 'c',
  ctrlKey: true,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...over,
});

describe('clipboardAction', () => {
  it('copies on Ctrl+C or Ctrl+Shift+C only while text is selected', () => {
    expect(clipboardAction(key({}), true)).toBe('copy');
    expect(clipboardAction(key({ shiftKey: true, key: 'C' }), true)).toBe('copy');
    expect(clipboardAction(key({}), false)).toBe('send');
  });

  it('goes by the physical key on a layout whose letters are not Latin (#580)', () => {
    // A Russian layout reports its own letter for the C and V keys.
    expect(clipboardAction(key({ key: 'с', code: 'KeyC' }), true)).toBe('copy');
    expect(clipboardAction(key({ key: 'м', code: 'KeyV' }), false)).toBe('pasteOrSend');
    expect(shortcutKey({ key: 'я', code: 'KeyZ' })).toBe('z');
    // A Latin layout keeps the letter on the key: AZERTY's A is on the Q key.
    expect(shortcutKey({ key: 'a', code: 'KeyQ' })).toBe('a');
    expect(shortcutKey({ key: 'Enter', code: 'Enter' })).toBe('enter');
  });

  it('pastes text on Ctrl+Shift+V, and on Ctrl+V unless the clipboard has none', () => {
    expect(clipboardAction(key({ key: 'V', shiftKey: true }), false)).toBe('paste');
    expect(clipboardAction(key({ key: 'v' }), true)).toBe('pasteOrSend');
  });

  it('sends everything else to Claude, Alt+V (image paste on Windows) included', () => {
    expect(clipboardAction(key({ type: 'keyup' }), true)).toBe('send');
    expect(clipboardAction(key({ ctrlKey: false }), true)).toBe('send');
    expect(clipboardAction(key({ altKey: true }), true)).toBe('send');
    expect(clipboardAction(key({ key: 'v', altKey: true, ctrlKey: false }), false)).toBe('send');
  });
});

describe('pasteText (#308)', () => {
  it('drops escape and other control characters, keeping tabs and line breaks', () => {
    const esc = String.fromCharCode(27);
    const hidden = `ls${esc}[201~${String.fromCharCode(13)}rm -rf x${esc}[Z`;
    expect(pasteText(hidden)).toBe(`ls[201~${String.fromCharCode(13)}rm -rf x[Z`);
    expect(pasteText(`a${String.fromCharCode(9)}b${String.fromCharCode(10)}c`)).toBe(
      `a${String.fromCharCode(9)}b${String.fromCharCode(10)}c`,
    );
    expect(pasteText(`x${String.fromCharCode(0x9b)}y${String.fromCharCode(0x7f)}z`)).toBe('xyz');
    expect(pasteText('plain text, café')).toBe('plain text, café');
  });
});

describe('cellColumns (#428)', () => {
  // A line as xterm keeps it: one cell per narrow character, two (the second empty) per wide one.
  const line = (text: string) => {
    const cells: { chars: string; width: number }[] = [];
    for (const ch of text) {
      const wide = /[\u3000-\u9fff\uff00-\uffef]/.test(ch);
      cells.push({ chars: ch, width: wide ? 2 : 1 });
      if (wide) cells.push({ chars: '', width: 0 });
    }
    return {
      length: cells.length,
      getCell: (x: number) => {
        const c = cells[x];
        return c && { getChars: () => c.chars, getWidth: () => c.width };
      },
    };
  };

  it('puts a path after wide characters in the cells it is drawn in', () => {
    const text = '修改 src/app.ts:3';
    const [m] = pathMentions(text);
    const cols = cellColumns(line(text));
    expect(m?.start).toBe(3);
    expect(cols[m?.start ?? 0]).toBe(5);
    expect(cols[m?.end ?? 0]).toBe(5 + 'src/app.ts:3'.length - 1);
    // With narrow characters only, a column is the character's index.
    expect(cellColumns(line('a src/x.ts'))).toEqual([...Array(10).keys()]);
  });
});

describe('pathMentions (#345)', () => {
  it('finds relative and absolute paths, with the line after them', () => {
    expect(pathMentions('Error in src/routes/login.ts:42:7 here')).toEqual([
      { path: 'src/routes/login.ts', line: 42, start: 9, end: 32 },
    ]);
    expect(pathMentions('Update(src/x.ts)').map((m) => m.path)).toEqual(['src/x.ts']);
    expect(pathMentions('see D:\\shop\\src\\cart.ts and ./README.md').map((m) => m.path)).toEqual([
      'D:\\shop\\src\\cart.ts',
      './README.md',
    ]);
  });

  it('leaves out words, versions, and URLs', () => {
    expect(pathMentions('just words, v1.2.3, 3.14 and e.g. this')).toEqual([]);
    expect(pathMentions('https://github.com/a/b/blob/main/src/x.ts')).toEqual([]);
    expect(pathMentions('README.md alone')).toEqual([]);
  });

  it('takes spaces in the folders of an absolute path, and share paths (#450)', () => {
    expect(pathMentions('Edited C:\\Users\\Jane Doe\\repo\\src\\x.ts:3 just now')).toEqual([
      { path: 'C:\\Users\\Jane Doe\\repo\\src\\x.ts', line: 3, start: 7, end: 39 },
    ]);
    expect(pathMentions('Read \\\\nas\\team\\shop\\README.md').map((m) => m.path)).toEqual([
      '\\\\nas\\team\\shop\\README.md',
    ]);
    // Two paths on one line stay two, whichever slash the second uses.
    expect(pathMentions('C:\\a b\\x.ts and D:\\c\\y.ts').map((m) => m.path)).toEqual([
      'C:\\a b\\x.ts',
      'D:\\c\\y.ts',
    ]);
    expect(pathMentions('C:\\a\\x.ts and b\\y.ts').map((m) => m.path)).toEqual([
      'C:\\a\\x.ts',
      'b\\y.ts',
    ]);
    // A relative path does not take a space: it would start at the word before it.
    expect(pathMentions('see docs\\user guide\\intro.md').map((m) => m.path)).toEqual([
      'guide\\intro.md',
    ]);
  });
});

describe('fileLinkTarget (#345)', () => {
  const list = fileLinkList('D:\\Work Repos\\shop', ['src/routes/login.ts', 'README.md']);

  it("names one of the flight's files, written any way, and only those", () => {
    expect(fileLinkTarget(list, 'src/routes/login.ts')).toBe('src/routes/login.ts');
    expect(fileLinkTarget(list, 'src\\Routes\\Login.ts')).toBe('src/routes/login.ts');
    expect(fileLinkTarget(list, './README.md')).toBe('README.md');
    expect(fileLinkTarget(list, 'd:\\work repos\\SHOP\\src\\routes\\login.ts')).toBe(
      'src/routes/login.ts',
    );
    expect(fileLinkTarget(list, 'src/other.ts')).toBeNull();
    expect(fileLinkTarget(list, 'D:\\elsewhere\\src\\routes\\login.ts')).toBeNull();
  });

  it("reads a relative path from a subfolder flight's own folder first (#450)", () => {
    const sub = fileLinkList(
      'D:\\Work Repos\\shop',
      ['packages/api/src/index.ts', 'src/index.ts', 'packages/web/b.ts', 'README.md'],
      'd:\\work repos\\Shop\\packages\\api',
    );
    // Claude Code prints paths from its own folder: not the repo root's file of the same name.
    expect(fileLinkTarget(sub, 'src/index.ts')).toBe('packages/api/src/index.ts');
    expect(fileLinkTarget(sub, './src/index.ts')).toBe('packages/api/src/index.ts');
    expect(fileLinkTarget(sub, '../web/b.ts')).toBe('packages/web/b.ts');
    // A path that is not there is read from the root, as git prints them.
    expect(fileLinkTarget(sub, 'README.md')).toBe('README.md');
    // Never above the root.
    expect(fileLinkTarget(sub, '../../../outside/x.ts')).toBeNull();
  });

  it('takes an absolute path on a share like one on a drive (#450)', () => {
    const share = fileLinkList('\\\\nas\\team\\shop', ['src/x.ts']);
    expect(fileLinkTarget(share, '\\\\NAS\\team\\shop\\src\\x.ts')).toBe('src/x.ts');
    expect(fileLinkTarget(share, '\\\\nas\\other\\shop\\src\\x.ts')).toBeNull();
    const spaced = fileLinkList('C:\\Users\\Jane Doe\\repo', ['src/x.ts']);
    expect(fileLinkTarget(spaced, 'C:\\Users\\Jane Doe\\repo\\src\\x.ts')).toBe('src/x.ts');
  });
});
