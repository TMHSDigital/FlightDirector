import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_PHONES, PAIRING_MS, PAIRING_TRIES } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonStore } from './layouts.js';
import { CONFIRM_MS, PhoneRefusal, PhoneService, RATE_BURST } from './phone.js';

const LOGIN = 'jane@example.com';
let now: number;
let phone: PhoneService;

const service = (file: string | null = null) => new PhoneService({ file, now: () => now });

/** Pair one phone through the whole flow: the code, then the user's Allow at the PC. */
async function pairOne(p = phone, name = 'Pixel', login = LOGIN) {
  const { pairing } = p.startPairing();
  const waiting = p.pair(pairing?.code as string, name, login);
  expect(p.state().pairing?.waiting).toEqual({ name, login });
  expect(p.confirm(true)).toBe(true);
  return waiting;
}

beforeEach(async () => {
  vi.useFakeTimers();
  now = 1_000_000;
  phone = service();
  await phone.load();
  await phone.setEnabled(true);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('device access', () => {
  it('is off until the user turns it on, and pairs nothing while off', async () => {
    const off = service();
    await off.load();
    expect(off.state()).toMatchObject({ enabled: false, devices: [], pairing: null });
    expect(() => off.startPairing()).toThrow(/Turn on device access/);
    await expect(off.pair('a'.repeat(32), 'Pixel', LOGIN)).rejects.toThrow(PhoneRefusal);
    expect(off.authenticate('b'.repeat(64), LOGIN)).toBeNull();
  });

  it('pairs a phone the user confirms, and knows it again by its token and login', async () => {
    const paired = await pairOne();
    expect(paired.name).toBe('Pixel');
    expect(paired.token).toMatch(/^[0-9a-f]{64}$/);
    expect(phone.state()).toMatchObject({
      pairing: null,
      devices: [{ name: 'Pixel', login: LOGIN, pairedAt: now, connected: 0 }],
    });
    expect(phone.authenticate(paired.token, LOGIN)).toMatchObject({ name: 'Pixel' });
    // The same token from another tailnet login opens nothing, nor does a wrong one or none.
    expect(phone.authenticate(paired.token, 'carol@example.com')).toBeNull();
    expect(phone.authenticate('0'.repeat(64), LOGIN)).toBeNull();
    expect(phone.authenticate(null, LOGIN)).toBeNull();
  });

  it('keeps only a hash of the token on disk, and the phone across a restart', async () => {
    // Real file writes, which retry on a timer when Windows holds the file for a moment.
    vi.useRealTimers();
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd phone '));
    try {
      const file = path.join(dir, 'devices.json');
      const first = service(file);
      await first.load();
      await first.setEnabled(true);
      const paired = await pairOne(first);
      await first.dispose();
      const text = await readFile(file, 'utf8');
      expect(text).not.toContain(paired.token);
      expect(JSON.parse(text).devices[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
      const second = service(file);
      await second.load();
      expect(second.enabled()).toBe(true);
      expect(second.authenticate(paired.token, LOGIN)).toMatchObject({ name: 'Pixel' });
      // That saved when the phone was last seen: the folder goes only once the write is done.
      await second.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a wrong code, and cancels the pairing after too many', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    phone.startPairing();
    for (let i = 1; i <= PAIRING_TRIES; i++) {
      await expect(phone.pair('f'.repeat(32), 'Pixel', LOGIN)).rejects.toThrow(/not right/);
      expect(phone.state().pairing === null).toBe(i === PAIRING_TRIES);
    }
    await expect(phone.pair('f'.repeat(32), 'Pixel', LOGIN)).rejects.toThrow(/No pairing/);
    // In daemon.log, never with the code or the login; and Settings, Devices says why (#591).
    const lines = warned.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => /a wrong code \(try \d of \d\)/.test(l))).toHaveLength(
      PAIRING_TRIES,
    );
    expect(lines.some((l) => /too many wrong codes/.test(l))).toBe(true);
    expect(lines.join('\n')).not.toContain(LOGIN);
    expect(lines.join('\n')).not.toContain('f'.repeat(32));
    expect(phone.state().pairingEnded).toBe('too many wrong codes');
    phone.startPairing();
    expect(phone.state().pairingEnded).toBeUndefined();
    warned.mockRestore();
  });

  it('gives a code one use and five minutes', async () => {
    const { pairing } = phone.startPairing();
    const code = pairing?.code as string;
    const waiting = phone.pair(code, 'Pixel', LOGIN);
    // A second phone with the same code is refused while the first waits.
    await expect(phone.pair(code, 'Other', LOGIN)).rejects.toThrow(/already using/);
    phone.confirm(true);
    await waiting;
    await expect(phone.pair(code, 'Other', LOGIN)).rejects.toThrow(/No pairing/);

    const next = phone.startPairing().pairing?.code as string;
    now += PAIRING_MS;
    await expect(phone.pair(next, 'Late', LOGIN)).rejects.toThrow(/No pairing/);
    expect(phone.state().pairing).toBeNull();
  });

  it('pairs nothing the user refuses, cancels, or leaves unanswered', async () => {
    const refused = phone.pair(phone.startPairing().pairing?.code as string, 'A', LOGIN);
    phone.confirm(false);
    await expect(refused).rejects.toThrow(/refused at the PC/);

    const cancelled = phone.pair(phone.startPairing().pairing?.code as string, 'B', LOGIN);
    phone.cancelPairing();
    await expect(cancelled).rejects.toThrow(/cancelled at the PC/);

    const ignored = phone.pair(phone.startPairing().pairing?.code as string, 'C', LOGIN);
    const failed = expect(ignored).rejects.toThrow(/nobody confirmed/);
    await vi.advanceTimersByTimeAsync(CONFIRM_MS);
    await failed;
    expect(phone.state().devices).toEqual([]);
    expect(phone.confirm(true)).toBe(false);
  });

  it('ends the pairing when the phone stops waiting, so no token is made that nobody holds', async () => {
    const gone = new AbortController();
    const left = phone.pair(
      phone.startPairing().pairing?.code as string,
      'Gone',
      LOGIN,
      gone.signal,
    );
    const failed = expect(left).rejects.toThrow(/stopped waiting/);
    gone.abort();
    await failed;
    expect(phone.state().pairing).toBeNull();
    expect(phone.confirm(true)).toBe(false);
    expect(phone.state().devices).toEqual([]);
  });

  it('pairs at most five phones', async () => {
    for (let i = 0; i < MAX_PHONES; i++) await pairOne(phone, `Phone ${i}`);
    expect(() => phone.startPairing()).toThrow(/At most 5 devices/);
  });

  it('removes a phone at once: its token opens nothing and its connections close', async () => {
    const paired = await pairOne();
    const device = phone.authenticate(paired.token, LOGIN) as { id: string };
    const close = vi.fn();
    const forget = phone.track(device.id, close);
    expect(phone.state().devices[0]?.connected).toBe(1);
    expect(await phone.remove(device.id)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(phone.authenticate(paired.token, LOGIN)).toBeNull();
    expect(await phone.remove(device.id)).toBe(false);
    forget();
  });

  it('turned off, closes every phone and keeps the pairings for the next time', async () => {
    const paired = await pairOne();
    const device = phone.authenticate(paired.token, LOGIN) as { id: string };
    const close = vi.fn();
    phone.track(device.id, close);
    phone.startPairing();
    await phone.setEnabled(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(phone.state()).toMatchObject({ enabled: false, pairing: null });
    expect(phone.authenticate(paired.token, LOGIN)).toBeNull();
    await phone.setEnabled(true);
    expect(phone.authenticate(paired.token, LOGIN)).toMatchObject({ name: 'Pixel' });
    await phone.removeAll();
    expect(phone.authenticate(paired.token, LOGIN)).toBeNull();
  });

  it('removes and turns off at once even when devices.json cannot be written', async () => {
    const paired = await pairOne();
    const device = phone.authenticate(paired.token, LOGIN) as { id: string };
    const close = vi.fn();
    phone.track(device.id, close);
    const put = vi.spyOn(JsonStore.prototype, 'put').mockRejectedValue(new Error('disk full'));
    try {
      await expect(phone.remove(device.id)).rejects.toThrow('disk full');
      expect(close).toHaveBeenCalledTimes(1);
      expect(phone.authenticate(paired.token, LOGIN)).toBeNull();

      put.mockRestore();
      const other = await pairOne(phone, 'Tablet');
      const second = phone.authenticate(other.token, LOGIN) as { id: string };
      const closeAll = vi.fn();
      phone.track(second.id, closeAll);
      vi.spyOn(JsonStore.prototype, 'put').mockRejectedValue(new Error('disk full'));
      await expect(phone.removeAll()).rejects.toThrow('disk full');
      expect(closeAll).toHaveBeenCalledTimes(1);
      expect(phone.state().devices).toEqual([]);

      const changes = vi.fn();
      phone.onChange(changes);
      await expect(phone.setEnabled(false)).rejects.toThrow('disk full');
      expect(phone.enabled()).toBe(false);
      expect(changes).toHaveBeenCalled();
      // On that could not be written stays off.
      await expect(phone.setEnabled(true)).rejects.toThrow('disk full');
      expect(phone.enabled()).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('lets a phone make a few requests a second, with room for a page load', async () => {
    const paired = await pairOne();
    const { id } = phone.authenticate(paired.token, LOGIN) as { id: string };
    for (let i = 0; i < RATE_BURST; i++) expect(phone.mayRequest(id)).toBe(true);
    expect(phone.mayRequest(id)).toBe(false);
    now += 1000;
    expect(phone.mayRequest(id)).toBe(true);
  });

  it('notes when a phone was last seen', async () => {
    const paired = await pairOne();
    expect(phone.state().devices[0]?.lastSeenAt).toBeNull();
    now += 5000;
    phone.authenticate(paired.token, LOGIN);
    expect(phone.state().devices[0]?.lastSeenAt).toBe(now);
  });
});
