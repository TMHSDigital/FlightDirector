// Device access over Tailscale (docs/SPEC.md, Device access): which phones are paired, the pairing
// under way, and whether a request to the phone listener comes from one of them. The listener
// itself is phone-server.ts.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  MAX_PHONES,
  PAIRING_MS,
  PAIRING_TRIES,
  type PhoneDevice,
  PhoneFile,
  type PhonePairResponse,
  type PhoneState,
} from '@fd/shared';
import { RequestError } from './errors.js';
import { JsonStore } from './layouts.js';

/** A request from a phone that is refused, with the status it is answered with. */
export class PhoneRefusal extends RequestError {
  override readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const EMPTY: PhoneFile = { enabled: false, port: null, devices: [] };

/** How long a phone that gave the code waits for the user to confirm it at the PC. */
export const CONFIRM_MS = 2 * 60 * 1000;
/**
 * Requests a phone may make at once, and how many more it earns each second. Room for a page
 * load and a busy git panel (it reads again as flights work); a guard against a runaway page,
 * not a quota.
 */
export const RATE_BURST = 120;
export const RATE_PER_SECOND = 20;
/** A phone's "last seen" is written to disk no more often than this. */
const SEEN_SAVE_MS = 60 * 1000;

const sha256 = (text: string) => createHash('sha256').update(text).digest();

/** A tailnet login as daemon.log names it: 8 hex digits of its digest, never the login itself. */
export const loginTag = (login: string) => sha256(login.toLowerCase()).toString('hex').slice(0, 8);

interface Pairing {
  code: string;
  expiresAt: number;
  tries: number;
  waiting: {
    name: string;
    login: string;
    settle: (allow: boolean, why: string) => void;
  } | null;
  timer: ReturnType<typeof setTimeout>;
}

export interface PhoneOptions {
  /** devices.json, or null to keep it in memory (tests, a daemon with no data folder). */
  file: string | null;
  now?: () => number;
  /** 16 random bytes for a pairing code, 32 for a device token. */
  random?: (bytes: number) => Buffer;
}

export class PhoneService {
  readonly #store: JsonStore<PhoneFile>;
  readonly #now: () => number;
  readonly #random: (bytes: number) => Buffer;
  readonly #listeners = new Set<() => void>();
  /** What each device's open connections close with, so removing a phone ends them at once. */
  readonly #connections = new Map<string, Set<() => void>>();
  readonly #requests = new Map<string, Set<() => void>>();
  readonly #buckets = new Map<string, { tokens: number; at: number }>();
  #file: PhoneFile = EMPTY;
  #loaded = false;
  #pairing: Pairing | null = null;
  #port: number | null = null;
  #error: string | null = null;
  #page = false;
  #seenSavedAt = 0;

  constructor({ file, now = Date.now, random = randomBytes }: PhoneOptions) {
    // A devices.json that does not match its schema is kept aside and read as no phones: a
    // pairing is never guessed at.
    this.#store = new JsonStore<PhoneFile>(file, PhoneFile, EMPTY);
    this.#now = now;
    this.#random = random;
  }

  /** Read devices.json once; a read that fails leaves device access off and says why. */
  async load(): Promise<void> {
    if (this.#loaded) return;
    try {
      this.#file = await this.#store.get();
      this.#loaded = true;
    } catch (err) {
      this.#error = err instanceof Error ? err.message : String(err);
    }
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  #save(next: PhoneFile): Promise<void> {
    this.#file = next;
    return this.#store.put(next);
  }

  enabled(): boolean {
    return this.#file.enabled;
  }

  /** The port the listener last had, so Tailscale Serve keeps pointing at it. */
  savedPort(): number | null {
    return this.#file.port;
  }

  /** What the listener reports: the port it is on, or why it is not up. */
  async setListening(port: number | null, error: string | null = null): Promise<void> {
    this.#port = port;
    this.#error = error;
    if (port !== null && port !== this.#file.port) await this.#save({ ...this.#file, port });
    this.#changed();
  }

  setPage(found: boolean): void {
    this.#page = found;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (!this.#loaded) throw new RequestError(this.#error ?? 'devices.json has not been read');
    if (enabled === this.#file.enabled) return;
    try {
      await this.#save({ ...this.#file, enabled });
    } catch (err) {
      // On that could not be written stays off; off stays off while the app runs, written with
      // the next change that saves.
      if (enabled) this.#file = { ...this.#file, enabled: false };
      throw err;
    } finally {
      if (!enabled) {
        // Off closes every phone connection and any pairing; the pairings themselves are kept.
        this.cancelPairing();
        this.#closeAll();
      }
      this.#changed();
    }
  }

  state(): PhoneState {
    this.#expirePairing();
    return {
      enabled: this.#file.enabled,
      port: this.#port,
      error: this.#error,
      page: this.#page,
      devices: this.#file.devices.map(
        (d): PhoneDevice => ({
          id: d.id,
          name: d.name,
          login: d.login,
          pairedAt: d.pairedAt,
          lastSeenAt: d.lastSeenAt,
          connected: this.#connections.get(d.id)?.size ?? 0,
        }),
      ),
      pairing: this.#pairing
        ? {
            code: this.#pairing.code,
            expiresAt: this.#pairing.expiresAt,
            waiting: this.#pairing.waiting
              ? { name: this.#pairing.waiting.name, login: this.#pairing.waiting.login }
              : null,
          }
        : null,
      ...(this.#pairingEnded && !this.#pairing ? { pairingEnded: this.#pairingEnded } : {}),
    };
  }

  /** Why the last pairing ended without a phone, for Settings, Devices (#591). */
  #pairingEnded: string | null = null;

  // Pairing, at the PC.

  /** Start a pairing and show its code; one already under way is replaced. */
  startPairing(): PhoneState {
    if (!this.#file.enabled) throw new RequestError('Turn on device access first.');
    if (this.#file.devices.length >= MAX_PHONES) {
      throw new RequestError(`At most ${MAX_PHONES} devices can be paired. Remove one first.`);
    }
    this.cancelPairing();
    this.#pairingEnded = null;
    const expiresAt = this.#now() + PAIRING_MS;
    this.#pairing = {
      code: this.#random(16).toString('hex'),
      expiresAt,
      tries: 0,
      waiting: null,
      timer: setTimeout(() => this.cancelPairing('the pairing code ran out'), PAIRING_MS),
    };
    this.#pairing.timer.unref?.();
    this.#changed();
    return this.state();
  }

  cancelPairing(why = 'the pairing was cancelled at the PC'): void {
    const pairing = this.#pairing;
    if (!pairing) return;
    this.#pairing = null;
    clearTimeout(pairing.timer);
    pairing.waiting?.settle(false, why);
    // Settings, Devices says why the code went away (#591); a cancel at the PC needs no telling.
    this.#pairingEnded = why === 'the pairing was cancelled at the PC' ? null : why;
    if (why === 'too many wrong codes') {
      console.warn('daemon: phone pairing ended: too many wrong codes were given');
    }
    this.#changed();
  }

  #expirePairing(): void {
    if (this.#pairing && this.#now() >= this.#pairing.expiresAt) {
      this.cancelPairing('the pairing code ran out');
    }
  }

  /** The user's answer at the PC to the phone that gave the code. False when none waits. */
  confirm(allow: boolean): boolean {
    const waiting = this.#pairing?.waiting;
    if (!waiting) return false;
    waiting.settle(allow, 'the pairing was refused at the PC');
    return true;
  }

  // Pairing, from the phone.

  /**
   * A phone giving the pairing code. It waits for the user to confirm the phone's name and tailnet
   * login at the PC, then gets its own token, which is never kept or shown again.
   */
  pair(
    code: string,
    name: string,
    login: string,
    /** Aborted when the phone's request ends before the user has answered: it is then refused. */
    gone?: AbortSignal,
  ): Promise<PhonePairResponse> {
    this.#expirePairing();
    const pairing = this.#pairing;
    if (!this.#file.enabled || !pairing) {
      return Promise.reject(new PhoneRefusal(403, 'No pairing is under way. Start one at the PC.'));
    }
    if (!timingSafeEqual(sha256(pairing.code), sha256(code))) {
      pairing.tries += 1;
      // Who tried, by a short digest of their tailnet login (never the code, nor the login as
      // such), so a run of guesses is in daemon.log (#591).
      console.warn(
        `daemon: phone pairing: a wrong code (try ${pairing.tries} of ${PAIRING_TRIES}) from login ${loginTag(login)}`,
      );
      if (pairing.tries >= PAIRING_TRIES) this.cancelPairing('too many wrong codes');
      return Promise.reject(new PhoneRefusal(403, 'That pairing code is not right.'));
    }
    if (pairing.waiting) {
      return Promise.reject(new PhoneRefusal(409, 'Another device is already using this code.'));
    }
    return new Promise<PhonePairResponse>((resolve, reject) => {
      const wait = setTimeout(
        () => settle(false, 'nobody confirmed the pairing at the PC'),
        CONFIRM_MS,
      );
      wait.unref?.();
      const settle = (allow: boolean, why: string) => {
        clearTimeout(wait);
        if (this.#pairing === pairing) {
          // One use: the code is spent whether the user allowed it or not.
          this.#pairing = null;
          clearTimeout(pairing.timer);
        }
        if (!allow) {
          this.#changed();
          reject(new PhoneRefusal(403, `Not paired: ${why}.`));
          return;
        }
        if (this.#file.devices.length >= MAX_PHONES) {
          this.#changed();
          reject(new PhoneRefusal(409, `At most ${MAX_PHONES} devices can be paired.`));
          return;
        }
        const token = this.#random(32).toString('hex');
        const device = {
          id: randomUUID(),
          name,
          login,
          tokenHash: sha256(token).toString('hex'),
          pairedAt: this.#now(),
          lastSeenAt: null,
        };
        this.#save({ ...this.#file, devices: [...this.#file.devices, device] }).then(
          () => {
            this.#changed();
            resolve({ token, name });
          },
          (err: unknown) => {
            this.#file = {
              ...this.#file,
              devices: this.#file.devices.filter((d) => d.id !== device.id),
            };
            this.#changed();
            reject(err);
          },
        );
      };
      pairing.waiting = { name, login, settle };
      // A phone that left gets no token nobody holds: the pairing ends, as if refused.
      gone?.addEventListener('abort', () => {
        if (pairing.waiting?.settle === settle) settle(false, 'the device stopped waiting');
      });
      this.#changed();
    });
  }

  // Requests from paired phones.

  /**
   * The paired phone this token and tailnet login belong to, or null. The login must be the one
   * the user confirmed when pairing, so a token carried to another tailnet account opens nothing.
   */
  authenticate(token: string | null, login: string): { id: string; name: string } | null {
    if (!this.#file.enabled || token === null) return null;
    const hash = sha256(token);
    let found: PhoneFile['devices'][number] | null = null;
    // Every device is compared, so the time taken says nothing about which one matched.
    for (const device of this.#file.devices) {
      if (timingSafeEqual(hash, Buffer.from(device.tokenHash, 'hex'))) found = device;
    }
    if (!found || found.login !== login) return null;
    this.#seen(found.id);
    return { id: found.id, name: found.name };
  }

  #seen(id: string): void {
    const now = this.#now();
    this.#file = {
      ...this.#file,
      devices: this.#file.devices.map((d) => (d.id === id ? { ...d, lastSeenAt: now } : d)),
    };
    if (now - this.#seenSavedAt < SEEN_SAVE_MS) return;
    this.#seenSavedAt = now;
    this.#store
      .put(this.#file)
      .catch((err) => console.error('daemon: saving devices.json failed:', err));
  }

  /** Whether this phone may make one more request now: a few a second, with room for a page load. */
  mayRequest(id: string): boolean {
    const now = this.#now();
    const bucket = this.#buckets.get(id) ?? { tokens: RATE_BURST, at: now };
    const tokens = Math.min(
      RATE_BURST,
      bucket.tokens + ((now - bucket.at) / 1000) * RATE_PER_SECOND,
    );
    if (tokens < 1) {
      this.#buckets.set(id, { tokens, at: now });
      return false;
    }
    this.#buckets.set(id, { tokens: tokens - 1, at: now });
    return true;
  }

  /** Note an open connection of a phone's; `close` ends it. Returns what forgets it again. */
  track(id: string, close: () => void): () => void {
    const set = this.#connections.get(id) ?? new Set();
    this.#connections.set(id, set);
    set.add(close);
    this.#changed();
    return () => {
      if (!set.delete(close)) return;
      if (set.size === 0) this.#connections.delete(id);
      this.#changed();
    };
  }

  /** A request of this device's, being answered: `stop` ends it if the device is removed. */
  hold(id: string, stop: () => void): () => void {
    const set = this.#requests.get(id) ?? new Set();
    this.#requests.set(id, set);
    set.add(stop);
    return () => {
      set.delete(stop);
      if (set.size === 0 && this.#requests.get(id) === set) this.#requests.delete(id);
    };
  }

  #close(id: string): void {
    for (const stop of [...(this.#requests.get(id) ?? [])]) stop();
    for (const close of [...(this.#connections.get(id) ?? [])]) close();
    this.#connections.delete(id);
    this.#buckets.delete(id);
  }

  #closeAll(): void {
    for (const id of new Set([...this.#connections.keys(), ...this.#requests.keys()])) {
      this.#close(id);
    }
  }

  /** Forget a phone: its token opens nothing from now on, and its connections close at once. */
  async remove(id: string): Promise<boolean> {
    if (!this.#file.devices.some((d) => d.id === id)) return false;
    // Removed at once even when devices.json cannot be written: its token opens nothing while the
    // app runs, and the next change that saves writes it out.
    try {
      await this.#save({ ...this.#file, devices: this.#file.devices.filter((d) => d.id !== id) });
    } finally {
      this.#close(id);
      this.#changed();
    }
    return true;
  }

  async removeAll(): Promise<void> {
    try {
      await this.#save({ ...this.#file, devices: [] });
    } finally {
      this.#closeAll();
      this.#changed();
    }
  }

  /** For Quit: the last change is on disk, and nothing waits on a timer. */
  async dispose(): Promise<void> {
    this.cancelPairing('FlightDirector is quitting');
    this.#closeAll();
    await this.#store.settled();
  }
}
