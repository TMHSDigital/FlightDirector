// The repeating quick action (docs/SPEC.md, Assistant, Autopilot): one of the Assistant's quick
// actions, typed to it every N minutes through the app's own prompt path. Only the user sets,
// changes, keeps, or stops it (its routes carry the app's token; no tool of the Assistant's reaches
// it). It fires only when the Assistant is free and, for a check, only when something needs it;
// a turn it started runs at Limited until the user sends the Assistant something. settings.json
// only records it: every run starts with it off, and one saved there waits for the user's Keep or
// Stop.
import {
  type AssistantRepeat,
  assistantEnabled,
  type FlightInfo,
  type FlightStatus,
  fillQuickAction,
  type MissionInfo,
  type QuickAction,
  quickActionByKey,
  type RepeatState,
  repeatRefusal,
  type Settings,
  type TurnStarter,
} from '@fd/shared';
import type { ChangeJournal } from './changes.js';
import { RequestError } from './errors.js';
import { trace } from './trace.js';

/** How often the repeat looks whether it is due. */
export const TICK_MS = 60_000;

/** How long after the user sent the Assistant something the repeat does not type to it. */
export const USER_SENT_MS = 30_000;

export interface RepeatDeps {
  flights: () => FlightInfo[];
  missions: () => MissionInfo[];
  /** Whether the user is typing to this flight in its tile now. */
  hasDraft: (flightId: string) => boolean;
  /** Type a prompt into an idle or done flight, as the app does; false when it did not. */
  type: (flightId: string, text: string) => boolean;
  /** How many of the Assistant's asks wait on the user. */
  asksWaiting: () => number;
  settings: { get(): Promise<Settings>; put(next: Settings): Promise<void> };
  journal: ChangeJournal;
  log: (entry: { tool: string; text: string; outcome?: string }) => Promise<void>;
  now?: () => number;
}

/** An action that checks what changed: it fires only when something needs it. */
function isCheck(action: QuickAction): boolean {
  return action.id === 'needs-me' || /changes_since|board_digest/.test(action.prompt);
}

/**
 * Whether a UserPromptSubmit that no one in the app typed starts a turn from outside the app
 * (#637): only while the Assistant runs with Remote Control, and only when it was at rest (done
 * or idle), with no repeat turn open. One that comes mid-turn is part of that turn, as before.
 */
export function outsideTurn(me: FlightInfo, repeatTurnOpen: boolean): boolean {
  return (
    me.remote !== undefined &&
    me.exit === null &&
    !repeatTurnOpen &&
    (me.status === 'done' || me.status === 'idle')
  );
}

const assistantOf = (flights: readonly FlightInfo[]) =>
  flights.find((f) => f.role === 'assistant') ?? null;

export class RepeatService {
  readonly #deps: RepeatDeps;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #repeat: AssistantRepeat | null = null;
  #pending: AssistantRepeat | null = null;
  #nextAt: number | null = null;
  #lastAt: number | null = null;
  /** The journal's cursor at the last fire (or when the repeat began): what the next check reads from. */
  #cursor: number | null = null;
  /** Why it waits, worked out on the last tick: the Assistant off or stopped, or its action gone. */
  #blocked: string | null = null;
  /** The last turn it started ended on an error: it waits for a turn without one, or Resume. */
  #error: string | null = null;
  /** When the repeat's own turn started; null when no such turn is open. */
  #turnAt: number | null = null;
  #turnSeen = false;
  /**
   * The Assistant acts at Limited since the repeat last typed to it, until the user sends it
   * something themselves or it exits. Not ended by its hooks: it can post those itself.
   */
  #limited = false;
  /** The Assistant's status at the last look, to tell how it came to rest. */
  #lastStatus: FlightStatus | null = null;
  /** When the user last sent the Assistant something: its status says so only once Claude takes it. */
  #userAt: number | null = null;
  /**
   * Who the daemon saw send the Assistant something last (the user, the repeat, a report note),
   * until its next turn starts (#542). Its own hook token can post a UserPromptSubmit, so only a
   * turn one of these started is a new turn.
   */
  #typedBy: TurnStarter | null = null;
  /** Who started the Assistant's turn now: the user, unless the app typed it. */
  #turnBy: TurnStarter = 'user';
  /** When the Assistant's current turn started, as the daemon saw it; null before the first. */
  #turnStartedAt: number | null = null;
  /** Paused on a StopFailure whose error text the registry has not set yet. */
  #errorPending = false;
  #lastSkip: string | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  /** The first look after the repeat is set, a second later (#478). */
  #first: ReturnType<typeof setTimeout> | null = null;
  /** The read of what settings.json recorded, once started (load). */
  #loading: Promise<void> | null = null;
  /** A tick is running: another waits for the next one. */
  #ticking = false;

  constructor(deps: RepeatDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  /** Read what settings.json recorded: it waits for the user's word, never fires by itself. */
  load(): Promise<void> {
    this.#loading = (async () => {
      const saved = (await this.#deps.settings.get()).assistant?.repeat;
      this.#pending = saved ?? null;
      this.#changed();
    })();
    return this.#loading;
  }

  /**
   * Once what settings.json recorded has been read, so a save meanwhile does not drop it (#503).
   * A read that failed counts as done: there is nothing to keep.
   */
  async ready(): Promise<void> {
    await this.#loading?.catch(() => undefined);
  }

  /** Look once a minute. */
  start(): void {
    this.#timer ??= setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref?.();
  }

  dispose(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#clearFirst();
  }

  #clearFirst(): void {
    if (this.#first) clearTimeout(this.#first);
    this.#first = null;
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  state(): RepeatState {
    return {
      repeat: this.#repeat,
      pending: this.#pending,
      paused: this.#repeat ? (this.#blocked ?? this.#error) : null,
      nextAt: this.#repeat ? this.#nextAt : null,
      lastAt: this.#lastAt,
    };
  }

  /** What settings.json should record: the repeat in force, or the one waiting for the user. */
  saved(): AssistantRepeat | undefined {
    return this.#repeat ?? this.#pending ?? undefined;
  }

  /** Write `repeat` to settings.json; the state changes only once it is written (#478). */
  async #save(repeat: AssistantRepeat | undefined): Promise<void> {
    const settings = await this.#deps.settings.get();
    const { repeat: _old, ...assistant } = settings.assistant ?? {};
    const section = repeat ? { ...assistant, repeat } : assistant;
    const { assistant: _gone, ...rest } = settings;
    await this.#deps.settings.put(
      Object.keys(section).length ? { ...rest, assistant: section } : rest,
    );
  }

  /** The user sets the repeat: it may fire on the next look. Refused for an action that cannot repeat. */
  async set(next: AssistantRepeat): Promise<RepeatState> {
    const settings = await this.#deps.settings.get();
    const action = quickActionByKey(settings, next.action);
    if (!action) throw new RequestError(`There is no quick action "${next.action}" to repeat.`);
    const why = repeatRefusal(action, next.repo);
    if (why) throw new RequestError(`"${action.name}" cannot repeat: ${why}.`);
    const repeat =
      next.repo && /\{repo\}/.test(action.prompt)
        ? next
        : { action: next.action, minutes: next.minutes };
    await this.#save(repeat);
    this.#repeat = repeat;
    this.#pending = null;
    this.#begin();
    await this.#deps.log({
      tool: 'repeat',
      text: `The user set "${action.name}" to repeat every ${next.minutes} minutes${this.#repeat.repo ? `, in ${this.#repeat.repo}` : ''}.`,
    });
    this.#changed();
    return this.state();
  }

  #begin(): void {
    // Running (not in a test that ticks by hand): the first look comes in a second, not a minute.
    this.#clearFirst();
    if (this.#timer) {
      this.#first = setTimeout(() => {
        this.#first = null;
        void this.tick();
      }, 1000);
      this.#first.unref?.();
    }
    this.#nextAt = this.#now();
    this.#cursor = this.#deps.journal.cursor();
    this.#error = null;
    this.#blocked = null;
    this.#lastSkip = null;
  }

  async stop(): Promise<RepeatState> {
    const had = this.#repeat ?? this.#pending;
    await this.#save(undefined);
    this.#repeat = null;
    this.#pending = null;
    this.#nextAt = null;
    this.#clearFirst();
    // A turn it already started stays at Limited until that turn ends.
    if (had)
      await this.#deps.log({
        tool: 'repeat',
        text: `The user stopped the repeat of ${had.action}.`,
      });
    this.#changed();
    return this.state();
  }

  /** The user's answer after a restart: keep the saved repeat, or stop it. */
  async confirm(keep: boolean): Promise<RepeatState> {
    if (!keep || !this.#pending) return this.stop();
    this.#repeat = this.#pending;
    this.#pending = null;
    this.#begin();
    await this.#deps.log({
      tool: 'repeat',
      text: `The user kept the repeat of ${this.#repeat.action}.`,
    });
    this.#changed();
    return this.state();
  }

  /** The user lifts a pause from a turn that ended on an error. */
  resume(): RepeatState {
    this.#error = null;
    this.#errorPending = false;
    this.#changed();
    return this.state();
  }

  /**
   * Whether the Assistant acts at Limited because the repeat typed to it: from the repeat's prompt
   * until the user sends the Assistant something themselves (userActed) or it exits. Never on a
   * hook (the Assistant holds its own hook token and could post a Stop), a status, a timer, or the
   * user stopping the repeat. Until then it fails closed, also for a prompt of the user's that the
   * repeat's own typed past.
   */
  inRepeatTurn(): boolean {
    return this.#limited;
  }

  /**
   * The app typed the Assistant a note of its own (a report, #534): as after the repeat's prompt,
   * its turns run at Limited until the user sends it something themselves.
   */
  appTyped(): void {
    this.#typedBy = 'report';
    if (this.#limited) return;
    this.#limited = true;
    this.#changed();
  }

  /** Who started the Assistant's current turn (#542): the user, the repeat, or a report note. */
  turnStartedBy(): TurnStarter {
    return this.#turnBy;
  }

  /**
   * The Assistant's current turn, told apart by when it started: only a UserPromptSubmit after the
   * user, the repeat, or a report sent it something starts one. A UserPromptSubmit it posts itself,
   * with its own hook token, starts none, so it can neither reset its per-turn limit (#539) nor
   * change who the log says started the turn. Null before its first such turn.
   */
  assistantTurn(): { at: number; by: TurnStarter } | null {
    return this.#turnStartedAt === null ? null : { at: this.#turnStartedAt, by: this.#turnBy };
  }

  /** Whether a note from the app should wait: the repeat's own turn is open, or the user just wrote. */
  busyForNote(): boolean {
    return (
      this.#turnAt !== null || (this.#userAt !== null && this.#now() - this.#userAt < USER_SENT_MS)
    );
  }

  /**
   * The user sent a flight something from the app, a tile, or a phone (Enter, or a prompt): for
   * the Assistant, the turns from here on are the user's, at their level. One sent from the app
   * into a turn that runs (`joins`, #694) lifts nothing: a turn the repeat or a report note
   * started stays at Limited to its end.
   */
  userActed(flightId: string, joins = false): void {
    const me = assistantOf(this.#deps.flights());
    if (!me || me.id !== flightId || (joins && this.#limited)) return;
    this.#userAt = this.#now();
    this.#typedBy = 'user';
    if (!this.#limited) return;
    this.#limited = false;
    this.#changed();
  }

  /** A hook of any flight's, before the registry applies it: the Assistant's start and end its turns. */
  hook(flightId: string, payload: { hook_event_name: string; prompt?: unknown }): void {
    const me = assistantOf(this.#deps.flights());
    if (!me || me.id !== flightId) return;
    const event = payload.hook_event_name;
    // A turn starts only when the daemon saw someone send the Assistant something (#542): what
    // the app typed, or the user. Any other UserPromptSubmit is part of the turn it is in.
    if (event === 'UserPromptSubmit' && this.#typedBy !== null) {
      this.#turnBy = this.#typedBy;
      this.#typedBy = null;
      this.#turnStartedAt = this.#now();
    } else if (event === 'UserPromptSubmit' && outsideTurn(me, this.#turnAt !== null)) {
      // Remote Control (#637): a prompt no one in the app typed, while the Assistant was at
      // rest, came from Claude Duet, claude.ai, or the Claude app. It starts a turn at the level
      // the user set, but never lifts the repeat's Limited: its own token could post this too.
      this.#turnBy = 'outside';
      this.#turnStartedAt = this.#now();
      const length = typeof payload.prompt === 'string' ? payload.prompt.length : 0;
      trace.info('remote', 'outside turn', { flightId }, () => ({ length }));
      void this.#deps.log({
        tool: 'remote',
        text: `A message from outside the app (Remote Control), ${length} characters`,
      });
    }
    if (event === 'UserPromptSubmit' && this.#turnAt !== null) {
      this.#turnSeen = true;
      return;
    }
    if (event !== 'Stop' && event !== 'StopFailure') return;
    if (this.#turnAt !== null) {
      // A Stop before its prompt was taken belongs to another turn.
      if (!this.#turnSeen) return;
      this.#turnAt = null;
      this.#turnSeen = false;
      if (event === 'StopFailure' && this.#repeat) {
        // The registry has not applied the hook yet: the flight's turnError, when it has.
        this.#error = "the Assistant's last check ended on an error";
        this.#errorPending = true;
        void this.#deps.log({ tool: 'repeat', text: 'Paused', outcome: this.#error });
      }
      this.#changed();
      return;
    }
    // Any later turn of the Assistant's without an error lifts the pause.
    if (event === 'Stop' && this.#error) {
      this.#error = null;
      void this.#deps.log({ tool: 'repeat', text: 'Resumed after a turn without an error' });
      this.#changed();
    }
  }

  /** Called whenever the flights change: an exit ends the repeat's turn, and an error says what it was. */
  flightsChanged(): void {
    const me = assistantOf(this.#deps.flights());
    if ((this.#turnAt !== null || this.#limited) && (!me || me.exit)) {
      this.#turnAt = null;
      this.#turnSeen = false;
      this.#limited = false;
      this.#changed();
    }
    // A turn ended with Esc sends no Stop: it comes to rest from working a minute later, and the
    // repeat's turn is over for its schedule (#417). From needs-you it may be a permission prompt
    // that has waited a minute, still open (an open question stays needs-you, #573). The Limited
    // window stays until the user acts either way.
    const was = this.#lastStatus;
    this.#lastStatus = me?.status ?? null;
    if (
      this.#turnAt !== null &&
      this.#turnSeen &&
      was === 'working' &&
      (me?.status === 'idle' || me?.status === 'done')
    ) {
      this.#turnAt = null;
      this.#turnSeen = false;
      this.#changed();
    }
    if (this.#errorPending && me?.turnError) {
      this.#errorPending = false;
      this.#error = `the Assistant's last check ended on an error: ${me.turnError}`;
      this.#changed();
    }
  }

  async #skip(why: string | null): Promise<void> {
    if (why === this.#lastSkip) return;
    this.#lastSkip = why;
    if (why) await this.#deps.log({ tool: 'repeat', text: 'Waiting', outcome: why });
  }

  /** Look whether the repeat is due, and fire it when it may. */
  async tick(): Promise<void> {
    if (this.#ticking) return;
    this.#ticking = true;
    try {
      await this.#tick();
    } finally {
      this.#ticking = false;
    }
  }

  async #tick(): Promise<void> {
    const repeat = this.#repeat;
    if (!repeat) return;
    const settings = await this.#deps.settings.get();
    // Stopped or changed while the settings were read (#478).
    if (this.#repeat !== repeat) return;
    const flights = this.#deps.flights();
    const me = assistantOf(flights);
    const action = quickActionByKey(settings, repeat.action);
    const blocked = !assistantEnabled(settings)
      ? 'the Assistant is off (Settings, Assistant)'
      : !me || me.exit
        ? 'the Assistant is stopped'
        : !action
          ? `its quick action "${repeat.action}" was hidden or removed`
          : repeatRefusal(action, repeat.repo);
    if (blocked !== this.#blocked) {
      this.#blocked = blocked;
      this.#changed();
    }
    if (blocked || !me || !action || this.#error) return void this.#skip(blocked ?? this.#error);
    const now = this.#now();
    if (this.#nextAt !== null && now < this.#nextAt) return;
    const busy =
      me.status !== 'idle' && me.status !== 'done'
        ? `the Assistant is ${me.status}`
        : this.#deps.asksWaiting() > 0
          ? 'the Assistant waits on your answer to a card'
          : this.#deps.hasDraft(me.id) ||
              (this.#userAt !== null && now - this.#userAt < USER_SENT_MS)
            ? 'you are typing to the Assistant'
            : this.#turnAt !== null
              ? 'its last check is still running'
              : null;
    if (busy) return void this.#skip(busy);
    if (
      isCheck(action) &&
      !this.#deps.journal.relevantSince(this.#cursor ?? undefined, {
        flights,
        missions: this.#deps.missions(),
      })
    ) {
      // Nothing needs it: look again next minute, at no cost, and fire once something does.
      return void this.#skip(null);
    }
    const filled = fillQuickAction(action.prompt, repeat.repo ? { repo: repeat.repo } : {});
    if (!filled) return void this.#skip(`"${action.name}" cannot be filled in`);
    const cursor = this.#cursor ?? this.#deps.journal.cursor();
    const text = `${filled.text}\n\n(Repeating every ${repeat.minutes} minutes. What changed since the last check: board_digest or changes_since with cursor ${cursor}.)`;
    if (!this.#deps.type(me.id, text))
      return void this.#skip('the Assistant did not take the prompt');
    this.#turnAt = now;
    this.#turnSeen = false;
    this.#limited = true;
    this.#typedBy = 'repeat';
    this.#lastAt = now;
    this.#nextAt = now + repeat.minutes * 60_000;
    this.#cursor = this.#deps.journal.cursor();
    this.#lastSkip = null;
    await this.#deps.log({
      tool: 'repeat',
      text: `Typed "${action.name}" (every ${repeat.minutes} minutes)`,
    });
    this.#changed();
  }
}
