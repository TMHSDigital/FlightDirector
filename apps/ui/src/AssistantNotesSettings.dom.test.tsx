// @vitest-environment jsdom
import type { FlightInfo } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantNotesSettings } from './AssistantNotesSettings';
import { useBoard } from './store';
import { click, find, render } from './testDom';

const initial = useBoard.getState();
afterEach(() => useBoard.setState(initial, true));

function show(notes = '') {
  const onSave = vi.fn();
  const onRestart = vi.fn(async () => ({}));
  const ui = (saved: string) => (
    <AssistantNotesSettings notes={saved} onSave={onSave} onRestart={onRestart} />
  );
  const view = render(ui(notes));
  const box = find<HTMLTextAreaElement>('textarea', view.host);
  const write = (text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const leave = () =>
    act(() => void box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  return {
    ...view,
    box,
    onSave,
    onRestart,
    write,
    leave,
    saved: (s: string) => view.rerender(ui(s)),
  };
}

describe('AssistantNotesSettings (#697)', () => {
  it("saves the notes when the box is left, as the user's alone, and says when they apply", () => {
    const { host, box, onSave, write, leave, saved } = show();
    expect(box.maxLength).toBe(2000);
    for (const el of host.querySelectorAll('textarea, button')) {
      expect(el.hasAttribute('data-assistant-protected')).toBe(true);
    }
    expect(host.textContent).toContain('It reads them when it starts.');
    leave();
    expect(onSave).not.toHaveBeenCalled();
    write('  acme means D:\\work\\acme-api\n');
    leave();
    expect(onSave).toHaveBeenLastCalledWith('acme means D:\\work\\acme-api');
    saved('acme means D:\\work\\acme-api');
    expect(host.textContent).toContain('Saved. Restart it to use them now.');
    write(' ');
    leave();
    expect(onSave).toHaveBeenLastCalledWith(undefined);
  });

  it('saves what was typed when Settings closes without leaving the box', () => {
    const { onSave, write, rerender } = show('old');
    write('new');
    rerender(<p />);
    expect(onSave).toHaveBeenCalledExactlyOnceWith('new');
  });

  it('restarts the Assistant only while it runs', () => {
    const { host, onRestart } = show();
    const button = find<HTMLButtonElement>('button', host);
    expect(button.disabled).toBe(true);
    act(() =>
      useBoard.setState({ flights: [{ id: 'a', role: 'assistant', exit: null } as FlightInfo] }),
    );
    click(button);
    expect(onRestart).toHaveBeenCalledOnce();
  });
});
