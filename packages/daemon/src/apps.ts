// Connected apps (docs/SPEC.md, Connected apps; #691): apps on this PC that the user paired. This
// holds which there are, the pairing under way, and each app's connection. The listener is
// app-server.ts, the arithmetic app-pairing.ts, and the keys are kept by Electron main.
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import inspector from 'node:inspector';
import {
  type ActsLogLine,
  APP_LINK,
  AppActsMessage,
  type AppClosing,
  AppHello,
  AppId,
  AppMessage,
  AppName,
  type AppsState,
  Bytes32,
  ComputerLabel,
  errorText,
  MAX_APPS,
  PAIRING_IDENTITY,
  PairCommit,
  PairOk,
  PairOpen,
} from '@fd/shared';
import { z } from 'zod';
import { type ActsLink, AppActs, type AppActsOptions, no } from './app-acts.js';
import { ActsLog } from './app-acts-log.js';
import type { AppHost } from './app-host.js';
import {
  type Agreed,
  agree,
  b64,
  commitOf,
  hmac,
  type PairKeys,
  pairKeys,
  same,
  unb64,
} from './app-pairing.js';
import { AppServer, type AppSocket } from './app-server.js';
import { RequestError } from './errors.js';
import { writeFlushed } from './json-file.js';
import { JsonStore } from './layouts.js';

export const APP_PAIRING_MS = 5 * 60_000;
const TRIES = 3;
const HELLO_MS = 10_000;
const PING_MS = 20_000;
/** "Last here" goes to disk no more often than this. */
const SEEN_SAVE_MS = 60_000;
/** An app that connects more often than this in a minute is not let in. */
const MAX_VISITS = 30;

/** connected-apps.json. The keys are not in it. */
const AppsFile = z.object({
  on: z.boolean(),
  label: ComputerLabel,
  /** Tells an app one computer from another; random, and says nothing about this one. */
  computer: AppId.nullable(),
  /** Makes the ids an app sees of the folders; never sent. */
  secret: Bytes32.nullable().default(null),
  apps: z
    .array(
      z.object({
        id: AppId,
        name: AppName,
        pairedAt: z.number(),
        lastSeenAt: z.number().nullable(),
      }),
    )
    .max(MAX_APPS),
});
type AppsFile = z.infer<typeof AppsFile>;
const EMPTY: AppsFile = { on: false, label: 'This PC', computer: null, secret: null, apps: [] };

/** One app's live connection, after its hello. */
export interface AppConnection {
  readonly app: string;
  readonly name: string;
  send(message: unknown): void;
  destroy(): void;
}

interface Pairing {
  endsAt: number;
  timer: ReturnType<typeof setTimeout>;
  socket: AppSocket | null;
  app: string | null;
  triesLeft: number;
  agreed: Agreed | null;
  /** The digits are being checked, or were right and the app's last word is awaited. */
  busy: boolean;
  /** Its connection has closed. */
  gone: boolean;
}

export interface AppsOptions {
  /** connected-apps.json, or null to keep it in memory (tests). */
  file: string | null;
  /** app-acts.jsonl: what apps did, or null to keep it in memory. */
  logFile?: string | null;
  /** For tests: the parts of the Allow that are not for them to wait on. */
  acts?: Partial<Pick<AppActsOptions, 'offered' | 'now' | 'random' | 'debugged'>>;
  /** app-link.json: where an app finds the port. */
  linkFile: string | null;
  host: AppHost;
  version: string;
  startedAt?: number;
  now?: () => number;
}

export class AppsService {
  readonly #options: AppsOptions;
  readonly #store: JsonStore<AppsFile>;
  readonly #now: () => number;
  readonly #startedAt: number;
  readonly #listeners = new Set<() => void>();
  readonly #live = new Map<string, AppSocket>();
  #file: AppsFile = EMPTY;
  #loaded = false;
  #keys = new Map<string, Buffer>();
  #server: AppServer | null = null;
  #listening = false;
  #port: number | null = null;
  #error: string | null = null;
  #pairing: Pairing | null = null;
  #ended: string | null = null;
  #notice: string | null = null;
  #seenSavedAt = 0;
  #seenUnsaved = false;
  readonly #visits = new Map<string, number[]>();
  /** Turning on and off, one after the other. */
  #turn: Promise<void> = Promise.resolve();
  onReady: (connection: AppConnection) => (message: AppMessage) => void = () => () => {};
  front: () => boolean = () => false;
  /** Electron main says whether one of its windows has the focus. */
  onFront: (front: boolean) => void = () => {};
  onGone: (app: string) => void = () => {};
  /** Do one act of an app that may. */
  run: AppActsOptions['run'] = () => ({
    text: 'did nothing',
    done: Promise.resolve(no('refused', 'FlightDirector is still starting')),
  });
  /** The number a flight has for apps now. */
  rev: (flight: string) => number = () => 0;
  readonly acts: AppActs;
  onActs: () => void = () => {};
  readonly #log: ActsLog;

  /** Bring FlightDirector to the front, at a flight or as it is. */
  show(flight: string | null): void {
    void this.#options.host.show(flight);
  }

  /** What apps did lately, the newest first. */
  actsLog(): Promise<ActsLogLine[]> {
    return this.#log.last();
  }

  constructor(options: AppsOptions) {
    this.#options = options;
    this.#store = new JsonStore<AppsFile>(options.file, AppsFile, EMPTY);
    this.#now = options.now ?? Date.now;
    this.#startedAt = options.startedAt ?? this.#now();
    this.#log = new ActsLog(options.logFile ?? null);
    const { host } = options;
    this.acts = new AppActs({
      host,
      ours: () => this.#port ?? 0,
      run: (act, still) => this.run(act, still),
      log: (line) => this.#log.add(line),
      tell: (text) => void host.tell(text),
      debugged: async () => inspector.url() !== undefined || (await host.debugged()),
      changed: () => this.onActs(),
      ...options.acts,
    });
  }

  /** Read what was kept and listen if it was on. Never rejects: what went wrong is in the state. */
  async load(): Promise<void> {
    try {
      this.#file = await this.#store.get();
      this.#loaded = true;
    } catch (err) {
      this.#error = errorText(err);
      return;
    }
    if (this.#file.on) await this.#queue(() => this.#listen());
    else await this.#dropLink();
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  /** What the ids of folders are made with. */
  get secret(): Buffer {
    return unb64(this.#file.secret ?? '');
  }

  /** The port it listens on, or null. */
  get port(): number | null {
    return this.#port;
  }

  state(): AppsState {
    const p = this.#pairing;
    return {
      on: this.#file.on,
      listening: this.#listening,
      error: this.#error,
      label: this.#file.label,
      apps: this.#file.apps.map((a) => ({ ...a, connected: this.#live.has(a.id) })),
      pairing: p && { endsAt: p.endsAt, app: p.agreed ? p.app : null, triesLeft: p.triesLeft },
      ended: this.#ended,
      notice: this.#notice,
    };
  }

  async setOn(on: boolean): Promise<void> {
    if (!this.#loaded) throw new RequestError(this.#error ?? 'Connected apps could not be read.');
    await this.#queue(async () => {
      if (on) {
        if (this.#file.on && this.#listening) return;
        await this.#save({ ...this.#file, on });
        await this.#listen();
      } else {
        // Cut off first: a disk that is slow or full must not keep an app connected.
        this.#file = { ...this.#file, on };
        await this.#stop('off');
        await this.#save(this.#file);
      }
    });
    this.#changed();
  }

  async setLabel(label: string): Promise<void> {
    await this.#save({ ...this.#file, label });
    this.#changed();
  }

  /** Forget an app: its key goes, and its connection closes at once. */
  async remove(id: string): Promise<boolean> {
    if (!this.#file.apps.some((a) => a.id === id)) return false;
    this.#keys.delete(id);
    this.acts.leave(id);
    this.acts.forget(id);
    this.#live.get(id)?.end({ type: 'closing', why: 'removed' });
    await this.#save({ ...this.#file, apps: this.#file.apps.filter((a) => a.id !== id) });
    this.#changed();
    if (!(await this.#options.host.forget(id))) {
      console.error('daemon: the key of a removed app could not be deleted; it is not taken');
    }
    return true;
  }

  dismissNotice(): void {
    this.#notice = null;
    this.#changed();
  }

  /** The daemon stops: tell the apps why, and take the port's file away. */
  async dispose(why: 'quit' | 'update'): Promise<void> {
    await this.#queue(() => this.#stop(why));
    await this.#store.settled();
  }

  // Pairing

  async startPairing(): Promise<void> {
    if (!this.#listening) throw new RequestError('Turn on Connected apps first.');
    if (this.#file.apps.length >= MAX_APPS) {
      throw new RequestError(`At most ${MAX_APPS} apps can be connected. Remove one first.`);
    }
    if (this.#server?.blocked) {
      throw new RequestError('A program tried to connect too many times. Try again in a minute.');
    }
    if (this.#pairing) return;
    this.#ended = null;
    const pairing: Pairing = {
      endsAt: this.#now() + APP_PAIRING_MS,
      timer: setTimeout(
        () => this.#endPairing('It took longer than five minutes.'),
        APP_PAIRING_MS,
      ),
      socket: null,
      app: null,
      triesLeft: TRIES,
      agreed: null,
      busy: false,
      gone: false,
    };
    pairing.timer.unref();
    this.#pairing = pairing;
    this.#changed();
    // Without this check there is no pairing: a program could type the digits itself.
    if (!(await this.#options.host.watch(true)) && this.#pairing === pairing) {
      this.#endPairing('FlightDirector could not check that the digits come from your keyboard.');
    }
  }

  /** The digits field got or lost the focus: only what is typed in it counts. */
  fieldFocused(focused: boolean): void {
    if (this.#pairing) void this.#options.host.count(focused);
  }

  /**
   * Another program was at the door while an app is being paired. It may be the real one, kept out
   * by the one that came first, so the user hears of it.
   */
  #another(): void {
    if (!this.#pairing?.socket) return;
    this.#endPairing(
      'Another program tried to connect at the same time, so no app was connected. Try again.',
    );
  }

  cancelPairing(): void {
    if (this.#pairing) this.#endPairing(null);
  }

  #endPairing(why: string | null): void {
    const pairing = this.#pairing;
    if (!pairing) return;
    this.#pairing = null;
    clearTimeout(pairing.timer);
    pairing.socket?.destroy();
    this.#ended = why;
    void this.#options.host.watch(false);
    this.#changed();
  }

  #pair(socket: AppSocket): void {
    const pairing = this.#pairing;
    if (!pairing) {
      socket.destroy();
      return;
    }
    if (pairing.socket) {
      socket.destroy();
      this.#endPairing('Two programs asked at the same time, so neither was connected. Try again.');
      return;
    }
    pairing.socket = socket;
    const keys: PairKeys = pairKeys();
    const nonce = randomBytes(32);
    let commit: Buffer | null = null;
    const stop = (why: string) => {
      if (this.#pairing === pairing) this.#endPairing(why);
      else socket.destroy();
    };
    socket.onClose = () => {
      pairing.gone = true;
      if (!pairing.busy) stop('The app went away before it was connected.');
    };
    socket.onLine = (json) => {
      if (this.#pairing !== pairing) return;
      if (!commit) {
        const asked = PairCommit.safeParse(json);
        if (!asked.success) return stop('The app asked in a way FlightDirector does not know.');
        const name = asked.data.app;
        if (this.#file.apps.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
          return stop(`An app called ${name} is already connected. Remove that one first.`);
        }
        commit = unb64(asked.data.commit);
        pairing.app = asked.data.app;
        socket.send({
          type: 'pair.reply',
          pub: b64(keys.pub),
          nonce: b64(nonce),
          computer: this.#file.label,
        });
        return;
      }
      const opened = pairing.agreed ? null : PairOpen.safeParse(json);
      if (!opened?.success) return stop('The app asked in a way FlightDirector does not know.');
      const app = { pub: unb64(opened.data.pub), nonce: unb64(opened.data.nonce) };
      const agreed = same(commit, commitOf(app.pub, app.nonce))
        ? agree(keys.secret, app.pub, app, { pub: keys.pub, nonce })
        : null;
      if (!agreed) return stop('What the app sent does not fit together, so it was not connected.');
      pairing.agreed = agreed;
      // What was typed before the digits were asked for is not theirs.
      void this.#options.host.typed();
      this.#changed();
    };
  }

  /** The digits as the user typed them. Resolves to why they were not taken, or null. */
  async digits(digits: string): Promise<string | null> {
    const pairing = this.#pairing;
    const { agreed, socket, app } = pairing ?? {};
    if (!pairing || !agreed || !socket || !app || pairing.busy) {
      return 'No app is waiting for its digits.';
    }
    pairing.busy = true;
    const typed = await this.#options.host.typed();
    if (this.#pairing !== pairing) return this.#ended ?? 'The pairing has ended.';
    if (pairing.gone) {
      this.#endPairing('The app went away before it was connected.');
      return this.#ended;
    }
    if (!typed) {
      const why = 'FlightDirector could not check that the digits come from your keyboard.';
      this.#endPairing(why);
      return why;
    }
    if (typed.madeUp || typed.digits !== digits) {
      pairing.busy = false;
      return typed.madeUp
        ? 'Another program typed there. Type all six digits yourself, on the keyboard.'
        : 'Type all six digits again, on the keyboard and in one go. Pasting does not count.';
    }
    if (!same(Buffer.from(digits), Buffer.from(agreed.digits))) {
      pairing.triesLeft--;
      if (pairing.triesLeft === 0) {
        this.#endPairing('The digits were wrong three times.');
        return this.#ended;
      }
      pairing.busy = false;
      this.#changed();
      return 'Those are not the digits the app shows.';
    }
    const id = randomBytes(16);
    const appId = b64(id);
    const failed = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve('The app did not answer.'), HELLO_MS);
      const settle = (why: string | null) => {
        clearTimeout(timer);
        resolve(why);
      };
      socket.onClose = () => settle('The app went away before it was connected.');
      socket.onLine = (json) => {
        const ok = PairOk.safeParse(json);
        settle(
          ok.success && same(unb64(ok.data.mac), hmac(agreed.key, 'app'))
            ? null
            : 'What the app sent does not fit together, so it was not connected.',
        );
      };
      socket.send({
        type: 'pair.done',
        appId,
        mac: b64(hmac(agreed.key, 'flightdirector', id)),
      });
    });
    if (this.#pairing !== pairing) return this.#ended ?? 'The pairing has ended.';
    const kept = !failed && (await this.#options.host.keep(appId, b64(agreed.key)));
    if (this.#pairing !== pairing) {
      if (kept) void this.#options.host.forget(appId);
      return this.#ended ?? 'The pairing has ended.';
    }
    if (!kept) {
      this.#endPairing(failed ?? "The app's key could not be stored, so it was not connected.");
      return this.#ended;
    }
    this.#keys.set(appId, agreed.key);
    const added = { id: appId, name: app, pairedAt: this.#now(), lastSeenAt: null };
    // It is paired from here on: nothing that ends the pairing now may say otherwise.
    const saved = this.#save({ ...this.#file, apps: [...this.#file.apps, added] });
    this.#endPairing(null);
    try {
      await saved;
    } catch (err) {
      await this.remove(appId).catch(() => {});
      throw err;
    }
    return null;
  }

  // The listener

  #queue(step: () => Promise<void>): Promise<void> {
    this.#turn = this.#turn.then(step, step);
    return this.#turn;
  }

  async #listen(): Promise<void> {
    if (this.#listening) return;
    this.#error = null;
    const kept = await this.#options.host.keys();
    if (!kept) {
      this.#error = "Windows' protected storage could not be read, so no app can connect.";
      this.#changed();
      return;
    }
    this.#keys = new Map(
      this.#file.apps.flatMap((a) => {
        const key = kept[a.id];
        return key ? [[a.id, unb64(key)] as const] : [];
      }),
    );
    const server = new AppServer({
      ...(this.#options.now ? { now: this.#options.now } : {}),
      onRefused: (identity) => {
        this.#another();
        if (identity && this.#live.has(identity)) this.acts.second(identity);
      },
      keyOf: (identity) =>
        identity === PAIRING_IDENTITY
          ? this.#pairing
            ? Buffer.alloc(32)
            : null
          : (this.#keys.get(identity) ?? null),
      onConnection: (socket) =>
        socket.identity === PAIRING_IDENTITY ? this.#pair(socket) : this.#greet(socket),
    });
    try {
      const port = await server.listen();
      if (!this.#file.computer || !this.#file.secret) {
        const { computer, secret } = this.#file;
        await this.#save({
          ...this.#file,
          computer: computer ?? b64(randomBytes(16)),
          secret: secret ?? b64(randomBytes(32)),
        });
      }
      if (this.#options.linkFile) {
        await writeFlushed(this.#options.linkFile, JSON.stringify({ port, link: APP_LINK }));
      }
      this.#server = server;
      this.#port = port;
      this.#listening = true;
    } catch (err) {
      server.close();
      this.#error = errorText(err);
    }
    this.#changed();
  }

  async #stop(why: AppClosing): Promise<void> {
    this.#listening = false;
    this.#endPairing(null);
    this.acts.stop();
    const closed = [...this.#live.values()].map((socket) => {
      const gone = new Promise<void>((resolve) => {
        const was = socket.onClose;
        socket.onClose = () => {
          was();
          resolve();
        };
      });
      socket.end({ type: 'closing', why });
      return gone;
    });
    // Each closes by itself, or is cut off after a second.
    await Promise.all(closed);
    this.#server?.close();
    this.#server = null;
    this.#port = null;
    await this.#dropLink();
    if (this.#seenUnsaved) await this.#save(this.#file);
  }

  async #dropLink(): Promise<void> {
    if (!this.#options.linkFile) return;
    await rm(this.#options.linkFile, { force: true }).catch((err: unknown) =>
      console.error('daemon: app-link.json could not be removed:', err),
    );
  }

  /** An app that has shown its key: one at a time, and it says hello first. */
  #greet(socket: AppSocket): void {
    const app = this.#file.apps.find((a) => a.id === socket.identity);
    if (!app) {
      socket.destroy();
      return;
    }
    if (this.#live.has(app.id)) {
      socket.end({ type: 'busy' });
      this.acts.second(app.id);
      this.#notice = `Two programs connected as ${app.name}. Only the first was let in. If you did not start it twice, remove it and connect it again.`;
      this.#changed();
      return;
    }
    const now = this.#now();
    const visits = [...(this.#visits.get(app.id) ?? []).filter((at) => now - at < 60_000), now];
    this.#visits.set(app.id, visits);
    if (visits.length > MAX_VISITS) {
      socket.destroy();
      return;
    }
    const link: ActsLink = {
      ...{ app: app.id, name: app.name, port: socket.port },
      exported: (label) => socket.exported(label),
      send: (message) => socket.send(message),
    };
    let unanswered = 0;
    let handle: ((message: AppMessage) => void) | null = null;
    const late = setTimeout(() => {
      if (!handle) socket.destroy();
    }, HELLO_MS);
    const ping = setInterval(() => {
      if (unanswered >= 2) socket.destroy();
      else if (handle) {
        unanswered++;
        socket.send({ type: 'ping' });
      }
    }, PING_MS);
    late.unref();
    ping.unref();
    this.#live.set(app.id, socket);
    socket.onClose = () => {
      clearTimeout(late);
      clearInterval(ping);
      this.#live.delete(app.id);
      this.#seen(app.id);
      this.acts.disconnected(link);
      if (handle) this.onGone(app.id);
      this.#changed();
    };
    socket.onBad = () => this.acts.malformed(app.id);
    socket.onLine = (json) => {
      if (!handle) {
        const hello = AppHello.safeParse(json);
        if (!hello.success) return socket.destroy();
        if (!hello.data.links.includes(APP_LINK)) {
          return socket.end({ type: 'closing', why: 'version', links: [APP_LINK] });
        }
        socket.send({
          type: 'hello',
          link: APP_LINK,
          version: this.#options.version,
          startedAt: this.#startedAt,
          computer: { id: this.#file.computer, label: this.#file.label },
          // None: it can look, and nothing it sends will let it do more.
          acts: this.acts.offered ? 'closed' : 'none',
          front: this.front(),
        });
        handle = this.onReady({
          app: app.id,
          name: app.name,
          send: (message) => socket.send(message),
          destroy: () => socket.destroy(),
        });
        this.#seen(app.id);
        return;
      }
      const acting = this.acts.offered ? AppActsMessage.safeParse(json) : null;
      if (acting?.success) return this.acts.message(link, acting.data);
      const message = AppMessage.safeParse(json);
      if (!message.success) {
        this.acts.malformed(app.id);
        return socket.destroy();
      }
      if (message.data.type === 'pong') unanswered = 0;
      else if (message.data.type === 'ping') socket.send({ type: 'pong' });
      else if (message.data.type === 'bye') {
        this.acts.leave(app.id);
        socket.end();
      } else handle(message.data);
    };
    this.#changed();
  }

  #seen(id: string): void {
    const now = this.#now();
    const apps = this.#file.apps.map((a) => (a.id === id ? { ...a, lastSeenAt: now } : a));
    const next = { ...this.#file, apps };
    this.#seenUnsaved = true;
    if (now - this.#seenSavedAt < SEEN_SAVE_MS) {
      this.#file = next;
      return;
    }
    this.#seenSavedAt = now;
    void this.#save(next).catch((err: unknown) =>
      console.error('daemon: saving connected-apps.json failed:', err),
    );
  }

  #save(next: AppsFile): Promise<void> {
    this.#file = next;
    this.#seenUnsaved = false;
    return this.#store.put(next);
  }
}
