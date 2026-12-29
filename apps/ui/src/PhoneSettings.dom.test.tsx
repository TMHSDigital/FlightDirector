// @vitest-environment jsdom
import type { PhoneServeStatus, PhoneState } from '@fd/shared';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneApi } from './daemon';
import { PhoneSettings } from './PhoneSettings';
import { click, render } from './testDom';

const OFF: PhoneState = {
  enabled: false,
  port: null,
  error: null,
  page: true,
  devices: [],
  pairing: null,
};
const ON: PhoneState = { ...OFF, enabled: true, port: 4567 };
const SERVING: PhoneServeStatus = {
  installed: true,
  serving: true,
  url: 'https://pc.tail1234.ts.net:8443',
  funnel: false,
  error: null,
};
const NOT_SERVING: PhoneServeStatus = { ...SERVING, serving: false, url: null };

let state: PhoneState;
let serve: PhoneServeStatus;
let phone: { [K in keyof PhoneApi]: ReturnType<typeof vi.fn<PhoneApi[K]>> };
let phoneServe: ReturnType<typeof vi.fn<(on: boolean) => Promise<unknown>>>;

async function show() {
  const view = render(<PhoneSettings phone={phone} shown />);
  // The first read of the daemon and of Tailscale.
  await act(async () => {});
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  return { ...view, button };
}

beforeEach(() => {
  state = OFF;
  serve = SERVING;
  const answer = (next: () => PhoneState) => async () => {
    state = next();
    return state;
  };
  phone = {
    get: vi.fn(async () => state),
    setEnabled: vi.fn(async (enabled: boolean) => {
      state = enabled ? ON : OFF;
      return state;
    }),
    startPairing: vi.fn(
      answer(() => ({
        ...state,
        pairing: { code: 'a'.repeat(32), expiresAt: Date.now() + 300_000, waiting: null },
      })),
    ),
    cancelPairing: vi.fn(answer(() => ({ ...state, pairing: null }))),
    confirm: vi.fn(answer(() => ({ ...state, pairing: null }))),
    remove: vi.fn(answer(() => ({ ...state, devices: [] }))),
    removeAll: vi.fn(answer(() => ({ ...state, devices: [] }))),
  };
  phoneServe = vi.fn(async (on: boolean) => {
    serve = on ? SERVING : NOT_SERVING;
    return serve;
  });
  (window as unknown as { fd: unknown }).fd = {
    phoneServeStatus: async () => serve,
    phoneServe,
  };
});
afterEach(() => {
  delete (window as unknown as { fd?: unknown }).fd;
});

describe('Settings, Devices', () => {
  it('is off until the switch is turned on, and shows nothing to pair with before', async () => {
    const { host, button } = await show();
    expect(host.textContent).toContain('Turn on device access');
    expect(button('Pair a device')).toBeUndefined();
    await act(async () => {
      (host.querySelector('input[type=checkbox]') as HTMLInputElement).click();
    });
    expect(phone.setEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(button('Pair a device')).toBeDefined();
  });

  it('says it is starting until the listener is up, and only then that a page is missing (#744)', async () => {
    const missing = 'The page for devices was not found';
    state = { ...ON, port: null, page: false };
    const starting = await show();
    expect(starting.host.textContent).toContain('Starting...');
    expect(starting.host.textContent).not.toContain(missing);
    state = { ...ON, page: false };
    const up = await show();
    expect(up.host.textContent).toContain(missing);
    expect(up.host.textContent).not.toContain('Starting...');
    state = { ...ON, port: null, page: false, error: 'EACCES' };
    const failed = await show();
    expect(failed.host.textContent).toContain('The listener for devices is not up: EACCES');
    expect(failed.host.textContent).not.toContain('Starting...');
  });

  it('shows the one command, and runs it only on Set up for me', async () => {
    state = ON;
    serve = NOT_SERVING;
    const { host, button } = await show();
    expect(host.querySelector('.phone-command')?.textContent).toBe(
      'tailscale serve --bg --https=8443 http://127.0.0.1:4567',
    );
    // Nothing to scan before Tailscale sends the port here.
    expect((button('Pair a device') as HTMLButtonElement).disabled).toBe(true);
    expect(phoneServe).not.toHaveBeenCalled();
    await act(async () => click(button('Set up for me') as HTMLElement));
    expect(phoneServe).toHaveBeenCalledExactlyOnceWith(true);
    expect(host.textContent).toContain('https://pc.tail1234.ts.net:8443');
  });

  it("shows a QR of this PC's tailnet address with the code, then the phone to confirm", async () => {
    state = ON;
    const { host, button } = await show();
    await act(async () => click(button('Pair a device') as HTMLElement));
    const qr = host.querySelector('.phone-qr');
    expect(qr?.querySelector('path')?.getAttribute('d')?.length).toBeGreaterThan(500);
    // For another PC, with no camera (#689): the address and the code to type.
    expect(host.querySelector('.phone-pairing')?.textContent).toContain(SERVING.url);
    expect(host.querySelector('.phone-code')?.textContent).toBe(Array(8).fill('aaaa').join(' '));
    // A phone gave the code: who it says it is, and the two answers.
    state = {
      ...state,
      pairing: {
        code: 'a'.repeat(32),
        expiresAt: Date.now() + 300_000,
        waiting: { name: 'Pixel', login: 'jane@example.com' },
      },
    };
    // Its next read of the daemon (every two seconds) shows it; a fresh page reads at once.
    const { host: next, button: nextButton } = await show();
    expect(next.querySelector('.phone-pairing')?.textContent).toContain('Pixel');
    expect(next.querySelector('.phone-pairing')?.textContent).toContain('jane@example.com');
    expect(next.querySelector('.phone-qr')).toBeNull();
    await act(async () => click(nextButton('Allow') as HTMLElement));
    expect(phone.confirm).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('lists paired phones and removes one', async () => {
    state = {
      ...ON,
      devices: [
        {
          id: '0b0e7f5a-4b0c-4a53-9d0a-3f5b7b1f2a10',
          name: 'Pixel',
          login: 'jane@example.com',
          pairedAt: 1,
          lastSeenAt: null,
          connected: 1,
        },
      ],
    };
    const { host, button } = await show();
    expect(host.querySelector('.phone-devices')?.textContent).toContain('connected now');
    await act(async () => click(button('Remove') as HTMLElement));
    expect(phone.remove).toHaveBeenCalledExactlyOnceWith('0b0e7f5a-4b0c-4a53-9d0a-3f5b7b1f2a10');
    expect(host.textContent).toContain('No device is paired.');
  });

  it('turned off, stops Tailscale Serve first, then the listener', async () => {
    state = ON;
    const { host } = await show();
    await act(async () => {
      (host.querySelector('input[type=checkbox]') as HTMLInputElement).click();
    });
    expect(phoneServe).toHaveBeenCalledExactlyOnceWith(false);
    expect(phone.setEnabled).toHaveBeenCalledExactlyOnceWith(false);
    expect(phoneServe.mock.invocationCallOrder[0]).toBeLessThan(
      phone.setEnabled.mock.invocationCallOrder[0] as number,
    );
  });

  it('turned off, keeps in sight what Tailscale said when Serve could not stop (#498)', async () => {
    state = ON;
    phoneServe.mockImplementation(async () => ({ ...SERVING, error: 'serve off failed' }));
    const { host } = await show();
    await act(async () => {
      (host.querySelector('input[type=checkbox]') as HTMLInputElement).click();
    });
    expect(phone.setEnabled).toHaveBeenCalledWith(false);
    expect(host.textContent).toContain('Tailscale: serve off failed');
  });

  it('is never left busy when the call to Tailscale fails (#498)', async () => {
    state = ON;
    serve = NOT_SERVING;
    phoneServe.mockImplementation(async () => {
      throw new Error('main did not answer');
    });
    const { host, button } = await show();
    await act(async () => click(button('Set up for me') as HTMLElement));
    expect(host.textContent).toContain('Tailscale: main did not answer');
    expect((host.querySelector('input[type=checkbox]') as HTMLInputElement).disabled).toBe(false);
  });
});
