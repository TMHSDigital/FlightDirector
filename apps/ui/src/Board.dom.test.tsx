// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Board } from './Board';
import type { DaemonClient } from './client';
import { addFlight, flightActions, gitApi, launchApi } from './daemon';
import { find, render } from './testDom';

const conn = { port: 1, token: 't', devCwds: [] };
const FOLDER = 'C:\\work\\my shop';

/** The body of each flight the board asked the daemon to start. */
const starts: string[] = [];

beforeEach(() => {
  starts.length = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  // Every call to Electron main answers with nothing, but for the folder the user picks.
  window.fd = new Proxy({} as typeof window.fd, {
    get: (_, name) => {
      if (name === 'pickFolder') return async () => FOLDER;
      if (String(name).startsWith('on')) return () => () => {};
      return async () => null;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url.endsWith('/flights')) starts.push(String(init.body));
      return new Response(JSON.stringify({ error: 'not in this test' }), { status: 500 });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

/** The real board, with the app's own calls to the daemon. */
function board() {
  return render(
    <Board
      client={{} as DaemonClient}
      saveLayouts={() => {}}
      addFlight={(conversation) => addFlight(conn, conversation)}
      launches={launchApi(conn)}
      actions={flightActions(conn)}
      resume={{ one: vi.fn(), dismiss: vi.fn(), dismissOne: vi.fn() }}
      git={gitApi(conn)}
      saveSettings={async () => {}}
      onReconnect={() => {}}
    />,
  );
}

describe('+ Flight on the board (#703)', () => {
  it.each([
    ['between Launch and Mission', '.add-flight-row'],
    ['on the empty board', '.board-start'],
  ])('%s asks for the picked folder and nothing else', async (_, place) => {
    const { host } = board();
    const button = find<HTMLButtonElement>(`${place} button[aria-label="+ Flight"]`, host);
    await act(async () => button.click());
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    expect(JSON.parse(starts[0] as string)).toEqual({ cwd: FOLDER });
  });
});
