// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeedbackDialog, feedbackDetails } from './FeedbackDialog';
import { useBoard } from './store';
import { find, render } from './testDom';

function set(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  useBoard.setState({ update: null });
});

describe('FeedbackDialog (#396)', () => {
  it("opens GitHub's new-issue page with what the user wrote and the details shown", () => {
    const openExternal = vi.fn();
    vi.stubGlobal('fd', { openExternal });
    window.fd = { openExternal } as never;
    const onClose = vi.fn();
    render(<FeedbackDialog view="list view" onClose={onClose} />);
    // The whole dialog is the user's own: the Assistant's window control cannot use it.
    expect(find('[role="dialog"]').hasAttribute('data-assistant-protected')).toBe(true);
    set(find<HTMLInputElement>('input[aria-label="Title"]'), 'Tile goes blank');
    set(find<HTMLTextAreaElement>('textarea'), 'After a resize, in C:\\Users\\Jane Doe\\shop.');
    expect(find('.feedback-form .error').textContent).toMatch(/user folder/);
    act(() => find<HTMLFormElement>('form.feedback-form').requestSubmit());
    const url = new URL(openExternal.mock.calls[0]?.[0] as string);
    expect(url.pathname).toBe('/TMHSDigital/FlightDirector/issues/new');
    expect(url.searchParams.get('title')).toBe('Tile goes blank');
    expect(url.searchParams.get('body')).toContain('View: list view');
    expect(url.searchParams.get('body')).toContain(find('.feedback-preview').textContent);
    expect(onClose).toHaveBeenCalled();
  });

  it('adds only the version, Windows, and the view', () => {
    expect(
      feedbackDetails(
        '1.15.1',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.7.0',
        'board',
      ),
    ).toBe('FlightDirector 1.15.1\nWindows NT 10.0\nView: board');
  });
});
