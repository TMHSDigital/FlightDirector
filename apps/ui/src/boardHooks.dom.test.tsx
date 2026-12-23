// @vitest-environment jsdom
import type { HotkeyAction } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

const reveal = vi.hoisted(() => vi.fn());
vi.mock('./reveal', () => ({ revealFlight: reveal }));

import { pointOutFlight, useFlightJumps, useInAppHotkeys } from './boardHooks';
import { flightRowKey } from './flightList';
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

function Jumps({ showTiles }: { showTiles: () => void }) {
  useFlightJumps({ activePanel: null } as never, showTiles);
  return null;
}

// A connected app may ask for a flight to be shown (#691): that is not the user looking at it.
it('points a flight out without opening it, and takes the keyboard from whatever had it', () => {
  const { host } = render(
    <div>
      <input />
      <button type="button" data-row={flightRowKey('f1')}>
        checkout form
      </button>
    </div>,
  );
  const row = host.querySelector('button') as HTMLElement;
  const seen = { scrolled: 0, lit: 0, clicked: 0 };
  row.scrollIntoView = () => void seen.scrolled++;
  row.animate = (() => void seen.lit++) as never;
  row.onclick = () => void seen.clicked++;
  const field = host.querySelector('input') as HTMLElement;
  for (const id of ['f1', 'gone"] *', null, 7]) {
    field.focus();
    pointOutFlight(id);
    expect(document.activeElement).toBe(document.body);
  }
  expect(seen).toEqual({ scrolled: 1, lit: 1, clicked: 0 });
});

// A jump from Electron main (a toast, the tray, the next-flight hotkey) leaves the list view (#497).
describe('useFlightJumps', () => {
  it('leaves the list view before it shows the flight', () => {
    const shown: string[] = [];
    reveal.mockImplementation((_api: unknown, f: { id: string }) => void shown.push(f.id));
    let focus: (id: string) => void = () => {};
    let next: () => void = () => {};
    const was = window.fd;
    window.fd = {
      ...was,
      onFocusFlight: (cb: (id: string) => void) => {
        focus = cb;
        return () => {};
      },
      onPointOutFlight: () => () => {},
      onNextFlight: (cb: () => void) => {
        next = cb;
        return () => {};
      },
    } as typeof window.fd;
    useBoard.setState({
      flights: [{ id: 'f1', status: 'needs-you', exit: null } as never],
    });
    const showTiles = vi.fn(() => shown.push('tiles'));
    render(<Jumps showTiles={showTiles} />);
    focus('f1');
    next();
    expect(shown).toEqual(['tiles', 'f1', 'tiles', 'f1']);
    focus('nobody');
    expect(showTiles).toHaveBeenCalledTimes(2);
    window.fd = was;
    useBoard.setState({ flights: [] });
  });
});
