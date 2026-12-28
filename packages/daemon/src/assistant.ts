// The Assistant flight (docs/SPEC.md, Assistant): one Claude Code session, with the role
// `assistant`, that the daemon starts with the app while the Assistant is on. It runs in its own
// folder in the app's data, resumes its own last conversation without asking, and stays stopped
// once it exits until the user starts it again. Its tools are in assistant-tools.ts.
import { mkdir } from 'node:fs/promises';
import {
  ASSISTANT_NAME,
  type AssistantLevel,
  type AssistantLevelState,
  assistantEnabled,
  assistantLevel,
  claudeFlags,
  type FlightInfo,
  SessionId,
  type Settings,
} from '@fd/shared';
import { z } from 'zod';
import { FlightError, type FlightRegistry } from './flights.js';
import { JsonStore, type SettingsStore } from './layouts.js';
import type { SignInWatch } from './sign-in.js';

/** The most answers about idle flights ("Leave it", "Ask me later") assistant.json keeps (#536). */
export const MAX_SAVED_FOLLOWUPS = 200;

/** One answer about an idle flight, by its Claude session (or its id when it has none). */
export const SavedFollowUp = z.object({
  key: z.string().min(1).max(300),
  decision: z.enum(['leave', 'later']),
  until: z.number().optional(),
});
export type SavedFollowUp = z.infer<typeof SavedFollowUp>;

/**
 * assistant.json: the Assistant's last Claude session, so its conversation outlives a restart, and
 * what the user answered about idle flights (#536).
 */
export const AssistantRecord = z.object({
  sessionId: SessionId.optional(),
  followUps: z.array(SavedFollowUp).max(MAX_SAVED_FOLLOWUPS).optional(),
});
export type AssistantRecord = z.infer<typeof AssistantRecord>;

/** Whatever is valid in an invalid assistant.json: its session, and each answer on its own. */
function salvageAssistant(json: unknown): AssistantRecord {
  const o = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
  const session = SessionId.safeParse(o.sessionId);
  const list = Array.isArray(o.followUps) ? o.followUps : [];
  const followUps = list
    .map((f) => SavedFollowUp.safeParse(f))
    .flatMap((r) => (r.success ? [r.data] : []))
    .slice(-MAX_SAVED_FOLLOWUPS);
  return { ...(session.success ? { sessionId: session.data } : {}), followUps };
}

export class AssistantStore extends JsonStore<AssistantRecord> {
  #chain: Promise<void> = Promise.resolve();

  constructor(file: string | null) {
    super(file, AssistantRecord, {}, salvageAssistant);
  }

  /** Change some fields and keep the rest, one change at a time so none is lost. */
  merge(patch: Partial<AssistantRecord>): Promise<void> {
    const next = this.#chain.then(async () => this.put({ ...(await this.get()), ...patch }));
    this.#chain = next.catch(() => {});
    return next;
  }
}

/** Its accent: a neutral from the brand's grays, so it reads as part of the app, not a flight. */
export const ASSISTANT_COLOR = '#9aa3ad';

/**
 * How soon a resumed Assistant must fail for its session to count as gone: `claude --resume` with
 * a conversation it no longer has exits at once, long before this.
 */
export const RESUME_FAIL_MS = 30_000;

export const ASSISTANT_OFF = 'The Assistant is turned off in Settings.';

export interface AssistantDeps {
  registry: FlightRegistry;
  settings: Pick<SettingsStore, 'get'>;
  signIn: Pick<SignInWatch, 'state' | 'onChange'>;
  store: AssistantStore;
  /** Where it runs: its own folder in the app's data, never one of the user's repos. */
  folder: string;
  /** The preflight found no `claude`: nothing to start. */
  claudeMissing?: boolean;
  /**
   * Whether a flight started now would reach the daemon: false until it listens, since the hook
   * and tool URLs written for a flight hold the daemon's address. Always when omitted.
   */
  canStart?: () => boolean;
  /** The Assistant log: each start says whether Remote Control is on, and its name (#637). */
  log?: (entry: { tool: string; text: string }) => Promise<void>;
  /** For tests: making its folder, and the clock. */
  mkdir?: (folder: string) => Promise<unknown>;
  now?: () => number;
}

/** How long a restart waits for the running Assistant to end before starting it again. */
export const RESTART_WAIT_MS = 10_000;

const logged = (what: string) => (err: unknown) => console.error(`daemon: ${what}:`, err);

export class AssistantService {
  readonly #deps: AssistantDeps;
  readonly #now: () => number;
  /** A start in progress, shared by every caller so two at once make one flight. */
  #starting: Promise<FlightInfo> | null = null;
  /** The setting as last seen; null until it has been read. */
  #enabled: boolean | null = null;
  /** Its level (see level()): Limited until the user says otherwise, in this run. */
  #level: AssistantLevel = 'limited';
  /** settings.json said Full when it was first read; null until then. */
  #wasFull: boolean | null = null;
  readonly #levelListeners = new Set<() => void>();
  /** It has been started by itself this run: once it exits, only the user starts it again. */
  #autoStarted = false;
  /** A flight started with --resume that has not been seen running yet, and when it started. */
  #resumed: { id: string; at: number } | null = null;
  /** A flight being stopped because the Assistant was turned off: it leaves the list as it exits. */
  #closing: string | null = null;
  /** The session id in assistant.json, so each one is written once. */
  #saved: string | null = null;
  #disposed = false;

  constructor(deps: AssistantDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    deps.registry.onChange(() => this.#flightsChanged());
    deps.signIn.onChange((state) => {
      if (state.known && state.loggedIn) void this.autoStart();
    });
  }

  /**
   * What the Assistant may do in the app right now. Held here for the run and never read from
   * settings at call time. It starts Limited on every run of the daemon and only setLevel, called
   * by the app's own route for the user, makes it Full: a settings.json that says `full` (the
   * user's choice from the last run, or something that wrote the file) is only a reason to ask
   * them (see state().pending). The Assistant has a shell and could write the file; that grants
   * nothing.
   */
  level(): AssistantLevel {
    return this.#level;
  }

  /** The level, and whether Full from the last run waits on the user to be kept. */
  state(): AssistantLevelState {
    return { level: this.#level, pending: this.#level !== 'full' && this.#wasFull === true };
  }

  /** The user chose a level, in the app. */
  setLevel(level: AssistantLevel): void {
    this.#level = level;
    // Answered: nothing waits on them any more.
    this.#wasFull = false;
    for (const listener of this.#levelListeners) listener();
  }

  /** Called when the level or what waits on the user changes. */
  onLevel(listener: () => void): void {
    this.#levelListeners.add(listener);
  }

  /**
   * The mode settings.json should hold: Full while it is on, or while Full from the last run
   * still waits for the user's answer (so saving something else meanwhile does not drop it).
   */
  savedMode(): 'full' | undefined {
    return this.#level === 'full' || this.#wasFull === true ? 'full' : undefined;
  }

  /** Where it runs: its own folder in the app's data. */
  get folder(): string {
    return this.#deps.folder;
  }

  /** The Assistant's flight, running or exited, if there is one. */
  flight(): FlightInfo | null {
    return this.#deps.registry.list().find((f) => f.role === 'assistant') ?? null;
  }

  /**
   * Start it because the user asked (Start Assistant, its hotkey): the one already running, or a
   * new one in place of an exited one, resuming its last conversation when it has one. Throws a
   * FlightError when the Assistant is off or cannot start.
   */
  start(): Promise<FlightInfo> {
    return this.#startOnce(false);
  }

  /**
   * Restart it so a setting that applies at its start (Remote Control, #637, its notes,
   * dictation, mode, model, or Chrome) applies now: the one running is stopped, then started
   * again on the same
   * conversation. Only the user asks for this, from Settings.
   */
  async restart(): Promise<FlightInfo> {
    const old = this.flight();
    if (old && !old.exit) {
      this.#deps.registry.stop(old.id);
      const until = this.#now() + RESTART_WAIT_MS;
      while (!this.flight()?.exit && this.#now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return this.#startOnce(false);
  }

  #startOnce(fresh: boolean): Promise<FlightInfo> {
    this.#starting ??= this.#start(fresh).finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  /** `fresh`: a new conversation, whatever assistant.json holds. */
  async #start(fresh: boolean): Promise<FlightInfo> {
    const { registry, folder, store } = this.#deps;
    const settings = await this.#deps.settings.get();
    this.#enabled ??= assistantEnabled(settings);
    this.#noteSaved(settings);
    // Its own permission mode and model, as chosen in Settings; they apply from this start on.
    // Claude in Chrome too: only the user turns it on, in Settings, which no tool of its own can.
    const { permissionMode, model, chrome, notes, voice } = settings.assistant ?? {};
    const args = claudeFlags({ mode: permissionMode, model, chrome });
    await (this.#deps.mkdir ?? ((f: string) => mkdir(f, { recursive: true })))(folder);
    // An assistant.json that cannot be read is no reason not to start: a new conversation then.
    const { sessionId } = fresh
      ? {}
      : await store.get().catch((err): AssistantRecord => {
          logged('assistant.json could not be read')(err);
          return {};
        });
    await registry.requireFolder(folder);
    // Checked after the last wait: turned off, or shutting down, meanwhile.
    if (!this.#enabled || this.#disposed) throw new FlightError(ASSISTANT_OFF);
    const old = this.flight();
    if (old && !old.exit) return old;
    if (old) registry.remove(old.id);
    if (!fresh) this.#saved = sessionId ?? null;
    const flight = registry.create(folder, {
      role: 'assistant',
      name: ASSISTANT_NAME,
      color: ASSISTANT_COLOR,
      args,
      ...(notes ? { notes } : {}),
      ...(voice ? { voice } : {}),
      ...(sessionId ? { resumeSessionId: sessionId } : {}),
    });
    this.#resumed = sessionId ? { id: flight.id, at: this.#now() } : null;
    void this.#deps.log?.({
      tool: 'session',
      text: flight.remote
        ? `Started with Remote Control as "${flight.remote}": reachable from Claude Duet, claude.ai, and the Claude app`
        : 'Started without Remote Control',
    });
    return flight;
  }

  /**
   * Start it without being asked, at most once a run: when the app starts, when Claude Code
   * becomes signed in, and when the Assistant is turned on. Not while it is off, `claude` is
   * missing, Claude Code is known to be signed out, or a flight of it (even an exited one) is
   * there. Never throws.
   */
  async autoStart(): Promise<void> {
    try {
      if (this.#autoStarted || this.#deps.claudeMissing || this.#disposed) return;
      if (this.#deps.canStart && !this.#deps.canStart()) return;
      if (this.#enabled === null || this.#wasFull === null) {
        const settings = await this.#deps.settings.get();
        this.#enabled ??= assistantEnabled(settings);
        this.#noteSaved(settings);
      }
      if (!this.#enabled || this.#autoStarted || this.flight()) return;
      const signIn = this.#deps.signIn.state();
      if (signIn.known && !signIn.loggedIn) return;
      this.#autoStarted = true;
      await this.start();
    } catch (err) {
      logged('the Assistant could not start')(err);
    }
  }

  /** The settings were saved: turned off, it stops and leaves the list; turned on, it starts. */
  async settingsChanged(next: Settings): Promise<void> {
    const on = assistantEnabled(next);
    const was = this.#enabled;
    this.#enabled = on;
    if (!on) {
      this.#autoStarted = false;
      const flight = this.flight();
      if (!flight) return;
      if (flight.exit) this.#deps.registry.remove(flight.id);
      else {
        this.#closing = flight.id;
        this.#deps.registry.stop(flight.id);
      }
    } else if (was === false) {
      await this.autoStart();
    }
  }

  /** The settings as first read: whether Full was on when the app last closed. Once. */
  #noteSaved(settings: Settings): void {
    if (this.#wasFull !== null) return;
    this.#wasFull = assistantLevel(settings) === 'full';
    if (this.#wasFull) for (const listener of this.#levelListeners) listener();
  }

  /** Read the settings now if they have not been, so state() knows what the last run left. */
  async ready(): Promise<void> {
    if (this.#wasFull !== null) return;
    try {
      this.#noteSaved(await this.#deps.settings.get());
    } catch (err) {
      logged('the settings could not be read')(err);
    }
  }

  /** Quit: the flights are about to be stopped, and none of that is news to act on. */
  dispose(): void {
    this.#disposed = true;
  }

  #flightsChanged(): void {
    if (this.#disposed) return;
    const { registry, store } = this.#deps;
    const flight = this.flight();
    if (!flight) return;
    if (this.#closing === flight.id) {
      if (!flight.exit) return;
      this.#closing = null;
      registry.remove(flight.id);
      // Turned on again while it was stopping.
      if (this.#enabled) void this.start().catch(logged('the Assistant could not start'));
      return;
    }
    if (flight.sessionId && flight.hasConversation && flight.sessionId !== this.#saved) {
      this.#saved = flight.sessionId;
      void store
        .merge({ sessionId: flight.sessionId })
        .catch(logged('saving assistant.json failed'));
    }
    if (this.#resumed?.id !== flight.id) return;
    const { at } = this.#resumed;
    if (!flight.exit) {
      // Claude reported in: the conversation is there.
      if (flight.status !== 'starting') this.#resumed = null;
      return;
    }
    this.#resumed = null;
    // It never got going: most likely Claude Code no longer has that conversation. Once, start a
    // new one. The record stays until the new conversation replaces it, since the failure may
    // have been something that passes (a sign-in that ran out), and the next run tries it again.
    const failed =
      !flight.stopped &&
      !flight.endedByWindows &&
      flight.exit.exitCode !== 0 &&
      this.#now() - at < RESUME_FAIL_MS;
    if (!failed) return;
    registry.remove(flight.id);
    void this.#startOnce(true).catch(logged('the Assistant could not start again'));
  }
}
