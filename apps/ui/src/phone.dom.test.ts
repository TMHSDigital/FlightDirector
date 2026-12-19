// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FdApi } from '../../desktop/src/preload-api';

const TOKEN = 'a'.repeat(64);

/** Load the module as the phone listener's copy of the page does: with the page marked. */
async function phonePage() {
  vi.resetModules();
  const meta = document.createElement('meta');
  meta.name = 'fd-phone';
  document.head.append(meta);
  const phone = await import('./phone');
  return { phone, fd: (window as unknown as { fd: FdApi }).fd };
}

function answer(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

describe('the phone page in a browser', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    document.head.querySelector('meta[name="fd-phone"]')?.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens GitHub links and nothing else', async () => {
    const { phone, fd } = await phonePage();
    expect(phone.onPhone).toBe(true);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fd.openExternal('https://github.com/x');
    for (const url of [
      'https://github.com.evil.example/',
      'http://github.com/',
      'javascript:alert(1)',
      'https://example.com/https://github.com/',
    ])
      fd.openExternal(url);
    expect(open.mock.calls).toEqual([['https://github.com/x', '_blank', 'noopener,noreferrer']]);
  });

  it('keeps the token once the PC allows the phone', async () => {
    const { phone } = await phonePage();
    answer(200, { token: TOKEN, name: 'iPhone' });
    await phone.pairPhone('0'.repeat(32), 'iPhone');
    expect(phone.phoneToken()).toBe(TOKEN);
  });

  it('keeps no token when the PC refuses, and says why', async () => {
    const { phone } = await phonePage();
    answer(403, { error: 'Not allowed at the PC' });
    await expect(phone.pairPhone('0'.repeat(32), 'iPhone')).rejects.toThrow(
      'Not allowed at the PC',
    );
    answer(403, 'not json');
    await expect(phone.pairPhone('0'.repeat(32), 'iPhone')).rejects.toThrow(
      'FlightDirector refused that (403).',
    );
    expect(phone.phoneToken()).toBeNull();
  });

  it('keeps no token from an answer that is not one', async () => {
    const { phone } = await phonePage();
    answer(200, { token: 'short', name: 'iPhone' });
    await expect(phone.pairPhone('0'.repeat(32), 'iPhone')).rejects.toThrow();
    expect(phone.phoneToken()).toBeNull();
  });
});
