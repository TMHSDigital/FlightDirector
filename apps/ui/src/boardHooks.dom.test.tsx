// @vitest-environment jsdom
import type { HotkeyAction } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useInAppHotkeys } from './boardHooks';
import { useBoard } from './store';
import { render } from './testDom';

type Actions = Partial<Record<HotkeyAction, () => void>>;

function Listener({ actions, modalOpen }: { actions: Actions; modalOpen: boolean }) {
  useInAppHotkeys(actions, modalOpen);
  return (
    <div className="monaco-editor">
      <textarea />
    </div>
  );
}

function setup(modalOpen = false) {
  const actions = { listView: vi.fn(), help: vi.fn(), nextFlight: vi.fn() };
  const view = render(<Listener actions={actions} modalOpen={modalOpen} />);
  return { actions, view };
}

/** A key press on `target` (the page by default), as the browser sends it; whether it was taken. */
function press(code: string, mods: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const e = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...mods });
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

afterEach(() => useBoard.setState({ recordingHotkey: false }));

// The board's own hotkeys, caught before the terminal sees the key (#358).
describe('useInAppHotkeys', () => {
  it('runs the bound in-app action once and keeps the key from the terminal', () => {
    const { actions } = setup();
    expect(press('KeyL', { ctrlKey: true, altKey: true })).toBe(true);
    expect(actions.listView).toHaveBeenCalledTimes(1);
  });

  it('lets an unbound key through to the terminal', () => {
    const { actions } = setup();
    expect(press('KeyL', { ctrlKey: true })).toBe(false);
    expect(actions.listView).not.toHaveBeenCalled();
  });

  it('does nothing while a hotkey is being recorded', () => {
    const { actions } = setup();
    useBoard.setState({ recordingHotkey: true });
    expect(press('KeyL', { ctrlKey: true, altKey: true })).toBe(false);
    expect(actions.listView).not.toHaveBeenCalled();
  });

  it('never runs a global action in the page: Electron main has those', () => {
    const { actions } = setup();
    expect(press('F12', { ctrlKey: true, altKey: true })).toBe(false);
    expect(actions.nextFlight).not.toHaveBeenCalled();
  });

  it("leaves F1 to the file editor's palette inside it, and opens the guide elsewhere", () => {
    const { actions, view } = setup();
    const inEditor = view.host.querySelector('textarea') as HTMLTextAreaElement;
    expect(press('F1', {}, inEditor)).toBe(false);
    expect(actions.help).not.toHaveBeenCalled();
    expect(press('F1')).toBe(true);
    expect(actions.help).toHaveBeenCalledTimes(1);
  });

  it('stands down for the board behind a modal dialog, but not for the guide', () => {
    const { actions } = setup(true);
    expect(press('KeyL', { ctrlKey: true, altKey: true })).toBe(false);
    expect(actions.listView).not.toHaveBeenCalled();
    expect(press('F1')).toBe(true);
    expect(actions.help).toHaveBeenCalledTimes(1);
  });
});
