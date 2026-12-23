// Whether a connected app may act (docs/SPEC.md, Connected apps, Acting; #691): one Allow of the
// user's for each start, its limits, and all that ends it. The key of an app lies on the disk,
// where another program of the user's can get at it, so the key alone opens nothing here. What
// the limits hold against is a program that only seems to be the app, so none trusts the app.
// The acts themselves are app-doing.ts.
import { createHash, randomBytes } from 'node:crypto';
import {
  type ActsLogLine,
  type ActsState,
  type ActsWhy,
  AppAct,
  type AppActsMessage,
  type AppProgram,
  showHidden,
} from '@fd/shared';
import type { AppHost } from './app-host.js';
import { b64, hmac, same, unb64 } from './app-pairing.js';

/**
 * Whether an app may be allowed to act at all. Off: the user decides that, in their own words to
 * whoever changes this line. No setting, file, or message turns it on.
 */
export const ACTS_OFFERED = false;

const MINUTE = 60_000;
export const ALLOW_MS = 8 * 60 * MINUTE;
const ASK_MS = 2 * MINUTE;
const OPEN_MS = 10_000;
const TRIES = 3;
const RESULT_MS = 14_000;
const MAX_KEPT_RESULTS = 1000;
const AWAY_TICKS = 20;
const TICK_MS = MINUTE / 2;
export const ACT_LIMITS = { minute: 6, tenMinutes: 20, starts: 5, allow: 150 } as const;
const MAX_NO_PRESS = 5;
/** From its arrival to its deed: later, the press says nothing of it any more. */
const DO_WITHIN_MS = 5000;

export type ActCode =
  | 'closed'
  | 'repeated'
  | 'changed'
  /** It stood in the prompt box when FlightDirector last looked, or was never sent. */
  | 'not-taken'
  /** Enter was pressed and Claude has not said that it began: nobody can say. */
  | 'unsure'
  | 'pending'
  | 'hands-off'
  | 'refused'
  | 'not-a-question'
  | 'incomplete'
  | 'too-many'
  /** Another act is still being done. */
  | 'busy'
  | 'no-press'
  | 'unknown';
export type ActOutcome = { ok: true } | { ok: false; code: ActCode; why: string };
export const no = (code: ActCode, why: string): ActOutcome => ({ ok: false, code, why });

/** These look like something other than the app at work: the user hears of them, and must say so
 *  before anything is asked again. */
const LOOKS_WRONG: Partial<Record<ActsWhy, string>> = {
  second: 'another program tried to connect as it',
  wrong: 'what it sent did not fit together',
  limit: 'it did more than it may',
  program: 'it was not the program you allowed',
  press: 'FlightDirector could not see you press a mouse button for what it did',
  debugger: 'a debugger was opened on FlightDirector',
};

/** An app's live connection, as the acts need it. */
export interface ActsLink {
  app: string;
  name: string;
  /** Key material of this one connection, the same at both ends. */
  exported(label: string): Buffer;
  /** The app's end of it on this PC. */
  port: number;
  send(message: unknown): void;
}

export interface AppActsOptions {
  host: Pick<AppHost, 'watch' | 'count' | 'typed' | 'presses' | 'press' | 'program'>;
  /** The port the app is connected to. */
  ours(): number;
  /**
   * Do one act; `text` says what it was, for the user. `still` is whether the app may act, asked
   * in the very step that does it; `drop` takes back what has not reached Claude yet.
   */
  run(
    act: AppAct,
    still: () => boolean,
  ): {
    text: string;
    said?: string;
    flight?: string | null;
    done: Promise<ActOutcome>;
    drop?(): void;
  };
  log(line: ActsLogLine): void;
  /** Said to the user outside the window too, when none of FlightDirector's is in front. */
  tell?(text: string): void;
  /** Whether a debugger can be, or is, on FlightDirector. */
  debugged(): Promise<boolean>;
  changed(): void;
  offered?: boolean;
  /** Milliseconds that only go forward, also while the PC sleeps (Windows' own do). */
  now?: () => number;
  random?: () => Buffer;
}

interface Ask {
  link: ActsLink;
  commit: Buffer;
  nonce: Buffer;
  digits: string | null;
  program: AppProgram | null;
  timer: ReturnType<typeof setTimeout>;
  triesLeft: number;
  busy: boolean;
  endsAt: number;
}

interface Grant {
  app: string;
  name: string;
  key: Buffer;
  program: AppProgram;
  link: ActsLink | null;
  bind: Buffer | null;
  since: number;
  times: number[];
  starts: number[];
  noPress: number[];
  taken: number;
  done: number;
  away: number;
  /** What is under way, to take back when the Allow ends. */
  running: Set<() => void>;
  timer: ReturnType<typeof setTimeout>;
  tick: ReturnType<typeof setInterval>;
  /** An act is under way. None waits in line: it would be done long after its press. */
  busy: boolean;
}

const digitsOf = (exported: Buffer, app: Buffer, host: Buffer) =>
  String(
    createHash('sha256')
      .update('fd-app-acts-digits-1')
      .update(exported)
      .update(app)
      .update(host)
      .digest()
      .readUInt32BE(0) % 1_000_000,
  ).padStart(6, '0');

const sameProgram = (a: AppProgram, b: AppProgram) =>
  a.pid === b.pid && a.startedAt === b.startedAt && a.file === b.file;

export class AppActs {
  readonly #options: AppActsOptions;
  readonly #now: () => number;
  readonly #random: () => Buffer;
  /** One at a time, for all apps: the bar and the question speak of one. */
  #ask: Ask | null = null;
  #grant: Grant | null = null;
  readonly #askedAt = new Map<string, number>();
  readonly #strikes = new Map<string, number>();
  /** The file each app ran from at its last Allow, in this run of FlightDirector. */
  readonly #files = new Map<string, string>();
  /** Why each app may not ask, until the user has read it; the first is shown. */
  readonly #notes = new Map<string, { name: string; text: string }>();
  #last: ActsState['last'] = null;
  #count = 0;
  readonly #results = new Map<string, { body: string; outcome: ActOutcome | null }>();

  constructor(options: AppActsOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => performance.now());
    this.#random = options.random ?? (() => randomBytes(32));
  }

  get offered(): boolean {
    return this.#options.offered ?? ACTS_OFFERED;
  }

  state(): ActsState {
    const ask = this.#ask;
    const grant = this.#grant;
    return {
      ask:
        ask?.digits && ask.program
          ? {
              ...{
                name: ask.link.name,
                file: showHidden(ask.program.file),
                triesLeft: ask.triesLeft,
              },
              runsSince: ask.program.startedAt,
              left: Math.max(0, ask.endsAt - this.#now()),
              otherFile:
                this.#files.has(ask.link.app) && this.#files.get(ask.link.app) !== ask.program.file,
            }
          : null,
      open: grant && {
        name: grant.name,
        left: Math.max(0, grant.since + ALLOW_MS - this.#now()),
        done: grant.done,
      },
      note: this.#notes.values().next().value ?? null,
      last: this.#last,
    };
  }

  // The Allow

  message(link: ActsLink, message: AppActsMessage): void {
    if (!this.offered) {
      this.#closed(link, 'refused');
      return;
    }
    if (message.type === 'acts.ask') void this.#asked(link, message.commit);
    else if (message.type === 'acts.open') void this.#opened(link, message.nonce);
    else if (message.type === 'acts.resume') void this.#resume(link, message.mac);
    else if (message.type === 'act.look') this.#look(link, message.id);
    else if (message.type === 'act') this.#act(link, message.body, message.mac);
    // Ending is always allowed, by whoever is there.
    else if (this.#grant?.app === link.app) this.end('ended');
    else if (this.#ask?.link === link) this.#drop('refused');
  }

  #closed(link: ActsLink, why: ActsWhy): void {
    link.send({ type: 'acts', state: 'closed', why });
  }

  async #asked(link: ActsLink, commit: string): Promise<void> {
    const now = this.#now();
    const before = this.#askedAt.get(link.app);
    if (
      this.#ask ||
      this.#grant ||
      this.#notes.has(link.app) ||
      (this.#strikes.get(link.app) ?? 0) >= TRIES ||
      (before !== undefined && now - before < MINUTE)
    ) {
      return this.#closed(link, 'refused');
    }
    this.#askedAt.set(link.app, now);
    const nonce = this.#random();
    this.#ask = {
      ...{ link, nonce, commit: unb64(commit), digits: null, program: null },
      timer: setTimeout(() => this.#drop('refused'), OPEN_MS),
      ...{ triesLeft: TRIES, busy: false, endsAt: now + OPEN_MS },
    };
    if (await this.#options.debugged()) return this.#drop('debugger');
    if (this.#ask?.nonce !== nonce) return;
    link.send({ type: 'acts.nonce', nonce: b64(nonce) });
  }

  async #opened(link: ActsLink, nonce: string): Promise<void> {
    const ask = this.#ask;
    if (!ask || ask.link !== link || ask.digits || ask.busy) return this.#wrong(link);
    const app = unb64(nonce);
    const commit = createHash('sha256').update('fd-app-acts-commit-1').update(app).digest();
    if (!same(commit, ask.commit)) return this.#wrong(link);
    ask.busy = true;
    const program = await this.#options.host.program(link.port, this.#options.ours());
    // Digits count only from a real keyboard, and the acts only with a real press each.
    const watching =
      program !== null &&
      (await this.#options.host.watch(true)) &&
      (await this.#options.host.presses(true));
    if (this.#ask !== ask) {
      this.#watch();
      return;
    }
    if (!watching) return this.#drop('refused');
    ask.program = program;
    ask.digits = digitsOf(link.exported('fd-app-acts-1'), app, ask.nonce);
    ask.busy = false;
    clearTimeout(ask.timer);
    ask.endsAt = this.#now() + ASK_MS;
    ask.timer = setTimeout(() => this.#drop('refused'), ASK_MS);
    // What was typed before is not theirs.
    void this.#options.host.typed();
    this.#options.changed();
  }

  /** The digits field, or the button of a note, got or lost the focus. */
  fieldFocused(focused: boolean): void {
    if (this.#ask?.digits) void this.#options.host.count(focused);
    // So Enter on that button can be told from one a program made up.
    else if (!this.#ask && this.#notes.size > 0) void this.#options.host.watch(focused);
  }

  /** The user typed the digits and pressed Allow. Resolves to why it was not taken, or null. */
  async allow(digits: string): Promise<string | null> {
    const ask = this.#ask;
    if (!ask?.digits || !ask.program || ask.busy) return 'No app is asking.';
    ask.busy = true;
    const typed = await this.#options.host.typed();
    // Taken in any case, so no act can use the press that allowed it.
    const pressed = (await this.#options.host.press()) === true || typed?.confirmed;
    const program = await this.#options.host.program(ask.link.port, this.#options.ours());
    const debugged = await this.#options.debugged();
    if (this.#ask !== ask) return 'The app has stopped asking.';
    ask.busy = false;
    if (debugged || !typed || !program || !sameProgram(program, ask.program)) {
      this.#drop(debugged ? 'debugger' : typed ? 'program' : 'refused');
      return 'FlightDirector could not check who asks, or that it was you who typed.';
    }
    if (typed.madeUp) return 'Another program typed there. Type all six digits on the keyboard.';
    if (typed.digits !== digits) {
      return 'Type all six digits again, on the keyboard and in one go. Pasting does not count.';
    }
    if (!pressed) return 'Press Allow with your mouse, or Enter on your keyboard.';
    if (!same(Buffer.from(digits), Buffer.from(ask.digits))) {
      ask.triesLeft--;
      if (ask.triesLeft === 0) this.#drop('refused');
      else this.#options.changed();
      return ask.triesLeft === 0
        ? 'The digits were wrong three times.'
        : 'Those are not the digits the app shows.';
    }
    clearTimeout(ask.timer);
    this.#ask = null;
    this.#open(ask.link, ask.program);
    return null;
  }

  /** Don't allow: the user's own no. */
  refuse(): void {
    if (!this.#ask) return;
    this.#drop('refused');
  }

  /** The ask is over with no Allow. After three of these nothing is asked until the user says so. */
  #drop(why: ActsWhy): void {
    const ask = this.#ask;
    if (!ask) return;
    this.#ask = null;
    clearTimeout(ask.timer);
    const strikes = (this.#strikes.get(ask.link.app) ?? 0) + 1;
    this.#strikes.set(ask.link.app, strikes);
    this.#closed(ask.link, why);
    if (strikes >= TRIES) this.#tellWrong(ask.link, 'it asked three times and none was allowed');
    else if (LOOKS_WRONG[why]) this.#tellWrong(ask.link, LOOKS_WRONG[why]);
    this.#log(ask.link.name, 'It asked to act, and was not allowed');
    this.#watch();
    this.#options.changed();
  }

  #open(link: ActsLink, program: AppProgram): void {
    const key = this.#random();
    this.#files.set(link.app, program.file);
    this.#strikes.delete(link.app);
    const grant: Grant = {
      ...{ app: link.app, name: link.name, key, program, link },
      ...{ bind: link.exported('fd-app-acts-bind-1'), since: this.#now() },
      ...{ times: [], starts: [], noPress: [], taken: 0, done: 0, away: 0 },
      running: new Set(),
      timer: setTimeout(() => this.end('time'), ALLOW_MS),
      // Counted in steps: the clock also runs while the PC sleeps, these do not.
      tick: setInterval(() => this.#tick(), TICK_MS),
      busy: false,
    };
    grant.timer.unref();
    grant.tick.unref();
    this.#grant = grant;
    this.#watch();
    link.send({ type: 'acts', state: 'open', grant: b64(key), left: ALLOW_MS });
    this.#log(link.name, 'You allowed it to act');
    this.#options.changed();
  }

  #tick(): void {
    const grant = this.#grant;
    if (!grant) return;
    if (this.#now() - grant.since >= ALLOW_MS) this.end('time');
    else if (grant.link) grant.away = 0;
    else if (++grant.away >= AWAY_TICKS) this.end('gone');
  }

  // What ends it

  /** End the Allow now. No check of any kind stands before this. */
  end(why: ActsWhy): void {
    const grant = this.#grant;
    if (!grant) return;
    this.#grant = null;
    clearTimeout(grant.timer);
    clearInterval(grant.tick);
    grant.key.fill(0);
    for (const drop of grant.running) drop();
    if (grant.link) this.#closed(grant.link, why);
    const wrong = LOOKS_WRONG[why];
    if (wrong) this.#tellWrong(grant, wrong);
    this.#watch();
    this.#log(grant.name, wrong ? `It may no longer act: ${wrong}` : 'It may no longer act');
    this.#options.changed();
  }

  #tellWrong({ app, name }: Pick<ActsLink, 'app' | 'name'>, why: string): void {
    const text = `${name} may not act: ${why}.`;
    this.#notes.set(app, { name, text });
    this.#options.tell?.(text);
  }

  /**
   * "Let it ask again": the user has read the note. Only from a real mouse or keyboard, or the
   * program that caused it could take its own lock off. Resolves to why it was not taken, or null.
   */
  async askAgain(): Promise<string | null> {
    const { host } = this.#options;
    const app = this.#notes.keys().next().value;
    if (app === undefined) return null;
    const keyed = !this.#ask && (await host.typed())?.confirmed;
    if ((await host.press()) !== true && !keyed) {
      return 'Press it with your mouse, or Enter on your keyboard.';
    }
    this.forget(app);
    return null;
  }
  /** Nothing is held against the app any more: the user said so, or removed it. */
  forget(app: string): void {
    this.#strikes.delete(app);
    this.#notes.delete(app);
    this.#watch();
    this.#options.changed();
  }

  /** Watch the keyboard and the mouse only while something here needs them. */
  #watch(): void {
    if (!this.#ask) void this.#options.host.watch(false);
    if (!this.#ask) void this.#options.host.presses(!!this.#grant || this.#notes.size > 0);
  }

  /** What came from the app fits nothing. */
  #wrong(link: Pick<ActsLink, 'app'>): void {
    if (this.#grant?.app === link.app) this.end('wrong');
    if (this.#ask?.link.app === link.app) this.#drop('wrong');
  }
  malformed(app: string): void {
    this.#wrong({ app });
  }
  /** Another connection used the app's key while one is live. */
  second(app: string): void {
    if (this.#grant?.app === app) this.end('second');
    if (this.#ask?.link.app === app) this.#drop('second');
  }
  /** The app said goodbye, was removed, or the whole link is turned off. */
  leave(app: string): void {
    if (this.#grant?.app === app) this.end('gone');
  }
  disconnected(link: Pick<ActsLink, 'app' | 'port'>): void {
    if (this.#ask?.link.app === link.app) this.#drop('gone');
    if (this.#grant?.link?.app === link.app) {
      this.#grant.link = null;
      this.#grant.bind = null;
    }
  }
  stop(): void {
    this.#drop('gone');
    this.end('gone');
  }

  async #resume(link: ActsLink, mac: string): Promise<void> {
    const grant = this.#grant;
    if (!grant || grant.app !== link.app) return this.#closed(link, 'gone');
    const bind = link.exported('fd-app-acts-bind-1');
    // One that is still bound has nothing to resume.
    if (grant.link || !same(unb64(mac), hmac(grant.key, 'resume', bind))) {
      this.#closed(link, 'wrong');
      return this.end('wrong');
    }
    grant.link = link;
    const program = await this.#options.host.program(link.port, this.#options.ours());
    if (this.#grant !== grant || grant.link !== link) return;
    if (!program) {
      // It could not be told: not its fault, and not a yes.
      grant.link = null;
      return this.#closed(link, 'refused');
    }
    if (!sameProgram(program, grant.program)) return this.end('program');
    grant.bind = bind;
    link.send({ type: 'acts', state: 'open', mac: b64(hmac(grant.key, 'resumed', bind)) });
    this.#options.changed();
  }

  // The acts

  #act(link: ActsLink, body: string, mac: string): void {
    const grant = this.#grant;
    if (!grant || grant.app !== link.app) {
      this.#closed(link, 'gone');
      return;
    }
    const { bind } = grant;
    if (grant.link !== link || !bind) {
      // Not resumed on this connection: who sends it is told, as the Allow has no other end.
      this.#closed(link, 'wrong');
      if (grant.link === link) grant.link = null;
      this.end('wrong');
      return;
    }
    if (!same(unb64(mac), hmac(grant.key, 'act', bind, body))) {
      this.end('wrong');
      return;
    }
    const act = parseAct(body);
    if (!act) {
      this.end('wrong');
      return;
    }
    const known = this.#results.get(act.id);
    if (known) {
      if (known.body !== body) {
        this.end('wrong');
        return;
      }
      this.#answer(grant, act.id, no('repeated', 'This was already sent.'));
      return;
    }
    this.#keep(act.id, body);
    const now = this.#now();
    const within = (times: number[], ms: number) => times.filter((at) => now - at < ms).length;
    grant.times = [...grant.times.filter((at) => now - at < 10 * MINUTE), now];
    if (act.do === 'start') {
      grant.starts = [...grant.starts.filter((at) => now - at < 10 * MINUTE), now];
    }
    grant.taken++;
    if (
      within(grant.times, MINUTE) > ACT_LIMITS.minute ||
      grant.times.length > ACT_LIMITS.tenMinutes ||
      grant.starts.length > ACT_LIMITS.starts ||
      grant.taken > ACT_LIMITS.allow
    ) {
      this.#finish(grant, act.id, no('too-many', 'That is more than an app may do.'));
      this.end('limit');
      return;
    }
    if (grant.busy) {
      const why = 'another act is still being done';
      this.#finish(grant, act.id, no('busy', why));
      this.#log(grant.name, `It tried to ${act.do}`, undefined, why);
      return;
    }
    grant.busy = true;
    void this.#do(grant, link, act)
      .catch((err: unknown) => {
        console.error('daemon: an act of a connected app failed:', err);
        this.#finish(grant, act.id, no('refused', 'FlightDirector could not do it.'));
      })
      .finally(() => {
        grant.busy = false;
      });
  }

  async #do(grant: Grant, link: ActsLink, act: AppAct): Promise<void> {
    if (this.#now() - grant.since >= ALLOW_MS) return this.end('time');
    // Taken now, for this act alone: after the checks an honest one could be too old.
    const arrived = this.#now();
    const pressed = await this.#options.host.press();
    // An app that went away meanwhile is nothing to warn of: it may resume.
    const broken = () => {
      if (grant.link === link) return false;
      this.#finish(grant, act.id, no('refused', 'The connection broke first.'));
      return true;
    };
    const program = await this.#options.host.program(link.port, this.#options.ours());
    const debugged = await this.#options.debugged();
    if (this.#grant !== grant) return;
    if (debugged) return this.end('debugger');
    if (broken()) return;
    if (!program) {
      this.#finish(grant, act.id, no('refused', 'FlightDirector could not tell who sent it.'));
      return;
    }
    if (!sameProgram(program, grant.program)) return this.end('program');
    if (pressed === null) return this.end('press');
    if (!pressed) {
      const now = this.#now();
      grant.noPress = [...grant.noPress.filter((at) => now - at < 10 * MINUTE), now];
      this.#finish(grant, act.id, no('no-press', 'No mouse button was pressed for it.'));
      this.#log(grant.name, `It tried to ${act.do}`, undefined, 'no mouse button was pressed');
      if (grant.noPress.length >= MAX_NO_PRESS) this.end('press');
      return;
    }
    if (this.#now() - arrived > DO_WITHIN_MS) {
      this.#finish(grant, act.id, no('refused', 'The checks before it took too long.'));
      return;
    }
    const still = () => this.#grant === grant && this.#now() - grant.since < ALLOW_MS;
    const { text, said, flight, done, drop } = this.#options.run(act, still);
    if (drop) grant.running.add(drop);
    const settled = done
      .catch((err: unknown): ActOutcome => {
        console.error('daemon: an act of a connected app failed:', err);
        return no('refused', 'FlightDirector could not do it.');
      })
      .then((outcome) => {
        if (drop) grant.running.delete(drop);
        this.#finish(grant, act.id, outcome);
        this.#log(grant.name, text, said, outcome.ok ? undefined : outcome.why);
        if (!outcome.ok) return;
        grant.done++;
        this.#last = {
          n: ++this.#count,
          text: showHidden(`Through ${grant.name}: ${text}`),
          flight: flight ?? null,
        };
        this.#options.tell?.(this.#last.text);
        this.#options.changed();
      });
    // Another act is taken once this one is done, or the app has waited long enough for it.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), RESULT_MS);
    });
    if ((await Promise.race([settled, late])) === 'late') {
      this.#answer(grant, act.id, no('pending', 'It is not known yet.'));
    }
    clearTimeout(timer);
  }

  #look(link: ActsLink, id: string): void {
    const grant = this.#grant;
    if (!grant || grant.link !== link || !grant.bind) {
      this.#closed(link, 'gone');
      return;
    }
    const known = this.#results.get(id);
    this.#answer(
      grant,
      id,
      known
        ? (known.outcome ?? no('pending', 'It is not known yet.'))
        : no('unknown', 'There was no such act.'),
    );
  }

  #keep(id: string, body: string): void {
    this.#results.set(id, { body, outcome: null });
    for (const [old] of this.#results) {
      if (this.#results.size <= MAX_KEPT_RESULTS) break;
      this.#results.delete(old);
    }
  }
  #finish(grant: Grant, id: string, outcome: ActOutcome): void {
    const kept = this.#results.get(id);
    if (kept) kept.outcome = outcome;
    this.#answer(grant, id, outcome);
  }
  #answer(grant: Grant, id: string, outcome: ActOutcome): void {
    // An Allow that has ended has no key to sign with.
    if (this.#grant !== grant || !grant.link || !grant.bind) return;
    const body = JSON.stringify({ id, ...outcome });
    const mac = b64(hmac(grant.key, 'result', grant.bind, body));
    grant.link.send({ type: 'act.result', body, mac });
  }

  #log(app: string, text: string, said?: string, refused?: string): void {
    this.#options.log({
      ...{ at: Date.now(), app, text: showHidden(text), refused },
      said: said === undefined ? undefined : showHidden(said.replaceAll('\r\n', '\n')),
    });
  }
}

function parseAct(body: string): AppAct | null {
  try {
    return AppAct.safeParse(JSON.parse(body)).data ?? null;
  } catch {
    return null;
  }
}
