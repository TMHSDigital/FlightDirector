// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PhonePair } from './PhonePair';
import { render } from './testDom';

const CODE = '0123456789abcdef0123456789abcdef';

function type(input: HTMLInputElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const refuse = () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ error: 'Not paired: the pairing was refused at the PC.' }, { status: 403 }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = '';
  window.localStorage.clear();
});

describe('pairing a device', () => {
  it('takes the code typed as Settings shows it, on a PC with no camera (#689)', async () => {
    const fetch = refuse();
    const { host } = render(<PhonePair />);
    const [code, name] = [...host.querySelectorAll('input')] as [
      HTMLInputElement,
      HTMLInputElement,
    ];
    const pair = host.querySelector('button') as HTMLButtonElement;
    expect(pair.disabled).toBe(true);
    await type(code, '0123 4567 89ab');
    expect(host.textContent).toContain('Not a whole code yet');
    expect(pair.disabled).toBe(true);
    await type(code, ' 0123 4567 89AB CDEF-0123 4567 89ab cdef ');
    await type(name, 'Laptop');
    pair.focus();
    await act(async () => pair.click());
    expect(document.activeElement).toBe(pair);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({
      code: CODE,
      name: 'Laptop',
    });
    // Refused at the PC: it says so, holds no token, and can be tried again.
    expect(host.querySelector('[role=alert]')?.textContent).toContain('refused at the PC');
    expect(window.localStorage.length).toBe(0);
    expect(pair.disabled).toBe(false);
  });

  it('needs no typing with the code from the QR in its address', () => {
    window.location.hash = `#pair=${CODE}`;
    const { host } = render(<PhonePair />);
    expect(host.querySelectorAll('input')).toHaveLength(1);
    expect((host.querySelector('button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('makes room for a new code once the one in its address was refused', async () => {
    window.location.hash = `#pair=${CODE}`;
    refuse();
    const { host } = await render(<PhonePair />);
    await act(async () => (host.querySelector('button') as HTMLButtonElement).click());
    expect(window.location.hash).toBe('');
    const code = host.querySelector('.phone-code-input') as HTMLInputElement;
    expect(code.value).toBe('0123 4567 89ab cdef 0123 4567 89ab cdef');
    // The whole address of a long PC name fits.
    expect(code.maxLength).toBeGreaterThan(300);
  });
});
