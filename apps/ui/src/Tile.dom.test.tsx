// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonClient } from './client';
import { Tile } from './Tile';
import { CTRL_V, pasteText } from './terminalKeys';
import { find, render } from './testDom';

/** The terminals the tiles made, newest last: a stand-in for xterm, which needs a canvas. */
const { terminals, driving } = vi.hoisted(() => ({
  terminals: [] as FakeTerminal[],
  driving: vi.fn(() => false),
}));

interface FakeTerminal {
  selection: string;
  keys: ((e: KeyboardEvent) => boolean) | null;
  paste: ReturnType<typeof vi.fn>;
  clearSelection: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  data: ((data: string) => void) | null;
}

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Record<string, unknown> = {};
    cols = 80;
    rows = 24;
    element: HTMLElement | undefined;
    textarea = undefined;
    buffer = { active: { getLine: () => undefined } };
    selection = '';
    keys: ((e: KeyboardEvent) => boolean) | null = null;
    paste = vi.fn();
    clearSelection = vi.fn(() => {
      this.selection = '';
    });
    focus = vi.fn();
    constructor() {
      terminals.push(this);
    }
    loadAddon() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    open(el: HTMLElement) {
      this.element = el;
    }
    write() {}
    resize() {}
    hasSelection() {
      return this.selection !== '';
    }
    getSelection() {
      return this.selection;
    }
    attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean) {
      this.keys = handler;
    }
    data: ((data: string) => void) | null = null;
    onData(handler: (data: string) => void) {
      this.data = handler;
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));
vi.mock('@xterm/addon-serialize', () => ({
  SerializeAddon: class {
    serialize() {
      return '';
    }
  },
}));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('./assistantDrive', () => ({ driving }));

const client = {
  attach: vi.fn(() => () => {}),
  input: vi.fn((_flightId: string, _data: string) => true),
  resize: vi.fn(),
};
const readText = vi.fn<() => Promise<string>>();
const writeText = vi.fn(async (_text: string) => {});

beforeEach(() => {
  terminals.length = 0;
  driving.mockReturnValue(false);
  client.input.mockClear();
  client.input.mockReturnValue(true);
  readText.mockReset();
  writeText.mockClear();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText, writeText },
  });
  (window as unknown as { fd: unknown }).fd = {
    openExternal: vi.fn(),
    pathForFile: (f: File) => `D:\\My Repo\\${f.name}`,
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { fd?: unknown }).fd;
});

let tiles = 0;
/**
 * One tile, its host element, and its terminal. Each is a new flight: a flight's tile mounted
 * again is covered by a copy of its last screen.
 */
function tile() {
  const flightId = `f${++tiles}`;
  const { host } = render(
    <Tile client={client as unknown as DaemonClient} flightId={flightId} focused={false} />,
  );
  const t = terminals.at(-1);
  if (!t) throw new Error('no terminal');
  return { el: find('.tile', host), t, flightId };
}

/** Let the clipboard's promise settle. */
const settle = () => act(async () => {});

const rightClick = (el: HTMLElement) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });

describe('Tile right-click', () => {
  it('pastes the clipboard, cleaned, when there is no selection', async () => {
    readText.mockResolvedValue('ls\u001b[31m\r\n');
    const { el, t } = tile();
    rightClick(el);
    await settle();
    expect(t.paste).toHaveBeenCalledExactlyOnceWith(pasteText('ls\u001b[31m\r\n'));
  });

  it('never reads or pastes the clipboard while the Assistant drives', async () => {
    driving.mockReturnValue(true);
    readText.mockResolvedValue('secret the user copied');
    const { el, t } = tile();
    rightClick(el);
    await settle();
    expect(readText).not.toHaveBeenCalled();
    expect(t.paste).not.toHaveBeenCalled();
  });

  it('copies and clears a selection, driving or not', async () => {
    for (const drives of [false, true]) {
      driving.mockReturnValue(drives);
      const { el, t } = tile();
      t.selection = 'picked';
      rightClick(el);
      await settle();
      expect(writeText).toHaveBeenLastCalledWith('picked');
      expect(t.clearSelection).toHaveBeenCalled();
      expect(t.paste).not.toHaveBeenCalled();
    }
  });
});

describe('Tile keys and pastes', () => {
  it('sends Ctrl+V to the flight when the clipboard has no text', async () => {
    readText.mockResolvedValue('');
    const { t, flightId } = tile();
    const e = new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true });
    expect(t.keys?.(e)).toBe(false);
    await settle();
    expect(client.input).toHaveBeenCalledExactlyOnceWith(flightId, CTRL_V);
    expect(t.paste).not.toHaveBeenCalled();
  });

  it('cleans a paste event and keeps it from xterm', () => {
    const { el, t } = tile();
    const later = vi.fn();
    el.addEventListener('paste', later);
    const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(e, 'clipboardData', {
      value: { getData: () => 'echo hi\u0007' },
    });
    act(() => {
      el.dispatchEvent(e);
    });
    expect(t.paste).toHaveBeenCalledExactlyOnceWith(pasteText('echo hi\u0007'));
    expect(e.defaultPrevented).toBe(true);
    expect(later).not.toHaveBeenCalled();
  });

  it('says when typed keys were not sent, until keys are sent again (#572)', () => {
    const { el, t, flightId } = tile();
    const wrap = el.parentElement as HTMLElement;
    client.input.mockReturnValue(false);
    act(() => t.data?.('a'));
    expect(client.input).toHaveBeenLastCalledWith(flightId, 'a');
    expect(wrap.querySelector('.tile-unsent')?.textContent).toMatch(/^Not sent/);
    client.input.mockReturnValue(true);
    act(() => t.data?.('b'));
    expect(wrap.querySelector('.tile-unsent')).toBeNull();
  });

  it('types the quoted paths of dropped files', () => {
    const { el, t } = tile();
    const files = [new File([''], 'a.ts'), new File([''], 'b c.ts')];
    const e = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files } });
    act(() => {
      el.dispatchEvent(e);
    });
    expect(t.paste).toHaveBeenCalledExactlyOnceWith(
      pasteText('"D:\\My Repo\\a.ts" "D:\\My Repo\\b c.ts"'),
    );
  });
});
