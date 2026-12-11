// @vitest-environment jsdom
import type { FileHits } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FindInFiles, hitsByFile } from './FindInFiles';
import type { GitApi } from './GitPanel';
import { click, find, press, render } from './testDom';

const hits: FileHits = {
  root: 'D:\\Work Repos\\shop',
  repo: true,
  truncated: false,
  hits: [
    { path: 'src/refund.ts', line: 3, text: 'export function refundAmount() {' },
    { path: 'src/cart.ts', line: 9, text: 'refundAmount(order)' },
    { path: 'src/refund.ts', line: 12, text: 'return refundAmount;' },
  ],
};

describe('FindInFiles (#347)', () => {
  it('searches on Enter and opens a hit at its line', async () => {
    const findInFiles = vi.fn(async () => hits);
    const onOpenFile = vi.fn();
    render(
      <FindInFiles
        flightId="api"
        git={{ findInFiles } as unknown as GitApi}
        onOpenFile={onOpenFile}
      />,
    );
    const box = find<HTMLInputElement>('.find-in-files input[type="search"]');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        box,
        'refundAmount',
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      press(box, 'Enter');
    });
    expect(findInFiles).toHaveBeenCalledExactlyOnceWith('api', 'refundAmount', false);
    const files = [...document.querySelectorAll('.find-file')].map((f) => f.textContent);
    expect(files).toEqual(['src/refund.ts', 'src/cart.ts']);
    const second = [...document.querySelectorAll<HTMLButtonElement>('.find-hits button')][1];
    click(second as HTMLButtonElement);
    expect(onOpenFile).toHaveBeenCalledWith('api', 'src/refund.ts', 'refund.ts', 12);
  });

  it('groups hits by file in the order git listed them', () => {
    expect(hitsByFile(hits.hits).map(([path, list]) => [path, list.length])).toEqual([
      ['src/refund.ts', 2],
      ['src/cart.ts', 1],
    ]);
  });
});
