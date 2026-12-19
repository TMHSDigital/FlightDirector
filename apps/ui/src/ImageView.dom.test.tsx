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
    const toggle = find<HTMLButtonElement>('.image-view .editor-bar button');
    click(toggle);
    expect(find('.image-frame').classList.contains('fit')).toBe(false);
    // One name in both states, its state in aria-pressed (#653).
    expect([toggle.textContent, toggle.getAttribute('aria-pressed')]).toEqual([
      'Actual size',
      'true',
    ]);
  });

  it('says so when the file cannot be drawn, instead of loading forever (#653)', async () => {
    render(
      <ImageView
        git={git(async () => ({ size: 10 }) as Blob)}
        flightId="f1"
        path="bad.png"
        visible
      />,
    );
    await act(async () => {});
    expect(find('.image-view .editor-bar').textContent).toContain('Loading...');
    act(() => {
      find('.image-frame img').dispatchEvent(new Event('error'));
    });
    expect(find('.image-view .editor-bar').textContent).toContain(
      'could not be shown as a picture',
    );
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
    const note = find('.git-note');
    expect(note.textContent).toMatch(/^Could not read this picture: .*too large/);
    expect(note.classList.contains('error')).toBe(true);
  });

  it('says sizes in bytes, KB, and MB', () => {
    expect([bytesText(900), bytesText(4096), bytesText(3 * 1024 * 1024)]).toEqual([
      '900 bytes',
      '4 KB',
      '3.0 MB',
    ]);
  });
});
