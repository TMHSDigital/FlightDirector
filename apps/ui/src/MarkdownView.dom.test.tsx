// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MarkdownHost, MarkdownView } from './MarkdownView';
import { click, render } from './testDom';

const fd = window as unknown as { fd?: unknown };
const { createObjectURL, revokeObjectURL } = URL;
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  delete fd.fd;
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

const host = (over: Partial<MarkdownHost> = {}): MarkdownHost => ({
  path: 'docs/PLAN.md',
  openFile: vi.fn(),
  readImage: vi.fn(async () => new Blob()),
  ...over,
});

describe('MarkdownView (#644)', () => {
  it('says an empty file is empty, instead of a blank pane (#653)', () => {
    const { host: el } = render(<MarkdownView text={'  \n\n'} host={host()} />);
    expect(el.textContent).toBe('This file is empty.');
  });

  it('draws headings, task lists, tables, and code', () => {
    const { host: el } = render(
      <MarkdownView
        text={
          '# Plan\n\n- [x] done\n- [ ] next\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```ts\nlet a = 1;\n```\n'
        }
        host={host()}
      />,
    );
    expect(el.querySelector('h1')?.textContent).toBe('Plan');
    const boxes = [...el.querySelectorAll<HTMLInputElement>('li.task input')];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
    expect(el.querySelector('td:last-child')?.getAttribute('style')).toContain('right');
    expect(el.querySelector('pre code')?.textContent).toBe('let a = 1;');
  });

  it('runs nothing and fetches nothing: HTML shows as text, remote pictures are not loaded', () => {
    const readImage = vi.fn(async () => new Blob());
    const { host: el } = render(
      <MarkdownView
        text={
          '<script>window.ran = 1</script>\n\nHi <b onclick="window.ran = 2">there</b> <img src=x onerror="window.ran = 3">\n\n![remote](https://example.com/a.png) [site](https://example.com) [bad](javascript:alert(1))\n'
        }
        host={host({ readImage })}
      />,
    );
    expect(el.querySelector('script, b, img, a, iframe')).toBeNull();
    expect(el.querySelector('[onclick], [onerror]')).toBeNull();
    expect(el.textContent).toContain('<script>window.ran = 1</script>');
    expect(el.textContent).toContain('not loaded from https://example.com/a.png');
    expect(readImage).not.toHaveBeenCalled();
    // Links to other sites and schemes are shown, not followed.
    expect(el.querySelectorAll('button')).toHaveLength(0);
    expect((window as unknown as { ran?: number }).ran).toBeUndefined();
  });

  it("opens another file of the root, a GitHub page in the browser, and reads the root's own pictures", async () => {
    const openFile = vi.fn();
    const openExternal = vi.fn();
    fd.fd = { openExternal };
    const readImage = vi.fn(async () => new Blob());
    const { host: el } = render(
      <MarkdownView
        text={'[spec](SPEC.md) [issue](https://github.com/o/r/issues/1) ![shot](images/a.png)\n'}
        host={host({ openFile, readImage })}
      />,
    );
    const [spec, issue] = [...el.querySelectorAll('button')];
    click(spec as HTMLElement);
    click(issue as HTMLElement);
    expect(openFile).toHaveBeenCalledWith('docs/SPEC.md');
    expect(openExternal).toHaveBeenCalledWith('https://github.com/o/r/issues/1');
    expect(readImage).toHaveBeenCalledWith('docs/images/a.png');
    await act(async () => {});
    expect(el.querySelector('img')?.getAttribute('src')).toBe('blob:picture');
  });
});
