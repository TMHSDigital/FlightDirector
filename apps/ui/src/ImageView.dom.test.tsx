// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitApi } from './GitPanel';
import { bytesText, ImageView } from './ImageView';
import { click, find, render } from './testDom';

const { createObjectURL, revokeObjectURL } = URL;
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

const git = (readImage: GitApi['readImage']) => ({ readImage }) as unknown as GitApi;

describe('ImageView (#644)', () => {
  it('shows the picture from its bytes, its size, and fits it or shows it at its own size', async () => {
    const blob = { size: 2048 } as Blob;
    const readImage = vi.fn(async () => blob);
    render(<ImageView git={git(readImage)} flightId="f1" path="docs/shot.png" visible />);
    await act(async () => {});
    expect(readImage).toHaveBeenCalledWith('f1', 'docs/shot.png');
    const img = find<HTMLImageElement>('.image-frame img');
    expect(img.getAttribute('src')).toBe('blob:picture');
    expect(img.alt).toBe('shot.png');
    expect(find('.image-view .editor-bar').textContent).toContain('2 KB');
    expect(find('.image-frame').classList.contains('fit')).toBe(true);
    click(find<HTMLButtonElement>('.image-view .editor-bar button'));
    expect(find('.image-frame').classList.contains('fit')).toBe(false);
  });

  it("says why when the picture can't be read", async () => {
    render(
      <ImageView
        git={git(async () => {
          throw new Error('picture too large to show (over 10 MB): big.png');
        })}
        flightId="f1"
        path="big.png"
        visible
      />,
    );
    await act(async () => {});
    expect(find('.git-note').textContent).toMatch(/too large/);
  });

  it('says sizes in bytes, KB, and MB', () => {
    expect([bytesText(900), bytesText(4096), bytesText(3 * 1024 * 1024)]).toEqual([
      '900 bytes',
      '4 KB',
      '3.0 MB',
    ]);
  });
});
