// What the user asks for by voice, passed on by a connected app whose switch is on (docs/SPEC.md,
// Connected apps, Flights by voice; #716): a message to a flight, a start, a stop, an end, and
// "never mind". Each is done at once, through what the board's own buttons use, and the sentence
// that says what was done is written here, for the app to read out.
import {
  type ActsLogLine,
  type AppSteer,
  type AppSteerResult,
  type FlightInfo,
  showHidden,
} from '@fd/shared';
import { turnRuns } from './activity.js';
import { type AnsweringApp, hides } from './app-answers.js';
import { lastPart, projectId, spoken, tellRefusal, theirs } from './app-board.js';
import { startRefusal } from './app-folders.js';
import { commandStart } from './assistant-limits.js';
import { sayWords, spokenName } from './card-speech.js';
import { scrubSecrets } from './diagnostics.js';
import { startFlight } from './flight-start.js';
import { missionList } from './mission-start.js';
import { newFlightArgs } from './repo-defaults.js';
import type { Services } from './routes/types.js';

/** Requests kept, over all apps, to tell one sent again from a new one. */
const KEPT = 200;

type Needs = Parameters<typeof missionList>[0] &
  Pick<Services, 'registry' | 'recent' | 'assistant' | 'git' | 'repoDefaults'> & {
    apps: Pick<Services['apps'], 'secret'>;
  };
type Ask<Do extends AppSteer['do']> = Extract<AppSteer, { do: Do }>;

interface Outcome {
  result: AppSteerResult;
  /** What the app reads out. */
  say: string;
  /** The flight it was about, or that was started. */
  flight: string | null;
}

/** What "never mind" takes back: the last message or start of an app. */
type Last =
  | { id: string; do: 'tell'; flight: string; text: string }
  | { id: string; do: 'start'; started: Promise<Outcome> };

const TEXT: Record<AppSteer['do'], string> = {
  tell: 'a message to',
  start: 'a start in',
  stop: 'stop',
  end: 'end',
  undo: 'never mind',
};

/**
 * The user's words as a prompt: never a command, and nothing after them that would turn the Enter
 * into a new line. Null when they hold what does not show, or nothing.
 */
export function promptOf(words: string): string | null {
  const text = words
    .replaceAll('\r\n', '\n')
    .replace(/^(?:\s|\u200c|\u200d|[\ufe00-\ufe0f])+/, '')
    .replace(/[\s\\]+$/, '');
  if (!text || hides(text)) return null;
  return commandStart(text) ? `By voice: ${text}` : text;
}

export class AppSteering {
  readonly #services: Needs;
  /** Whether the user lets this app do this, now. */
  readonly #on: (app: string) => boolean;
  readonly #log: (line: ActsLogLine) => void;
  readonly #kept = new Map<string, { key: string; outcome: Promise<Outcome> }>();
  readonly #last = new Map<string, Last>();

  constructor(services: Needs, on: (app: string) => boolean, log: (line: ActsLogLine) => void) {
    this.#services = services;
    this.#on = on;
    this.#log = log;
  }

  async steer(from: AnsweringApp, message: AppSteer): Promise<void> {
    from.send({ type: 'steered', id: message.id, ...(await this.#take(from, message)) });
  }

  #take(from: AnsweringApp, message: AppSteer): Promise<Outcome> {
    const { heard, voice, ...what } = message;
    const at = JSON.stringify([from.app, message.id]);
    const key = JSON.stringify(what);
    const was = this.#kept.get(at);
    // Sent again after a broken connection: it was done once, and is said to be done.
    if (was) {
      if (was.key === key) return was.outcome;
      return Promise.resolve(out('refused', 'That was already used for something else.'));
    }
    if (!this.#on(from.app)) {
      const say = 'Flights by voice is off. You can turn it on in Settings, Connected apps.';
      return Promise.resolve(out('off', say));
    }
    // Named before it is done: an ended flight can be closed meanwhile.
    const about = this.#about(message);
    const outcome = this.#do(from.app, message).catch((err: unknown): Outcome => {
      console.error('daemon: a request by voice failed:', err);
      return out('refused', 'That did not work.');
    });
    this.#kept.set(at, { key, outcome });
    for (const old of this.#kept.keys()) {
      if (this.#kept.size <= KEPT) break;
      this.#kept.delete(old);
    }
    void outcome.then(({ result, say }) => {
      const done = result === 'done' || result === 'held';
      this.#log({
        at: Date.now(),
        app: from.name,
        text: `${TEXT[message.do]}${about}`,
        ...(done ? { read: shown(say) } : { refused: shown(say) }),
        ...{ heard: shown(heard), voice },
      });
    });
    return outcome;
  }

  async #do(app: string, message: AppSteer): Promise<Outcome> {
    if (message.do === 'undo') return this.#undo(app, message);
    this.#last.delete(app);
    if (message.do === 'start') {
      const started = this.#start(app, message);
      this.#last.set(app, { id: message.id, do: 'start', started });
      return started;
    }
    const flight = this.#services.registry.find(message.flight);
    if (!flight || flight.exit) return out('gone', `${this.#who(flight)} has already ended.`);
    const no = theirs(flight, missionList(this.#services));
    if (no) return out('refused', `${this.#who(flight)} is not steered by voice: ${no}.`, flight);
    if (message.do === 'tell') return this.#tell(app, flight, message);
    return message.do === 'stop' ? this.#stop(flight) : this.#end(flight);
  }

  async #tell(app: string, flight: FlightInfo, message: Ask<'tell'>): Promise<Outcome> {
    const { registry } = this.#services;
    const who = this.#who(flight);
    const text = promptOf(message.text);
    if (!text) return out('refused', `I got no words for ${who}.`, flight);
    const no = tellRefusal(flight, missionList(this.#services));
    if (no) {
      const say =
        flight.status === 'needs-you' || flight.local === 'menu'
          ? `${who} waits for your answer first.`
          : `${who} takes no message now: ${no}.`;
      return out('refused', say, flight);
    }
    const how = registry.tell(flight.id, text);
    if (!how) return out('refused', `${who} takes no message now. Open it to see why.`, flight);
    this.#last.set(app, { id: message.id, do: 'tell', flight: flight.id, text });
    const said = sayWords(message.text);
    if (how === 'woken') {
      return out('held', `${who} was asleep. It wakes up and gets this: ${said}`, flight);
    }
    if (how === 'held') return out('held', `${who} gets this when it is free: ${said}`, flight);
    const lost = await registry.promptSettled(flight.id);
    return lost === null
      ? out('done', `Told ${who}: ${said}`, flight)
      : out('unsure', `${who} has not started on it yet. Open it to see.`, flight);
  }

  async #start(app: string, message: Ask<'start'>): Promise<Outcome> {
    const { registry, recent, assistant, apps } = this.#services;
    const text = message.text === undefined ? undefined : promptOf(message.text);
    if (text === null) return out('refused', 'I got no words for the new flight.');
    const { secret } = apps;
    const folder = (await recent.list()).find((r) => projectId(secret, r.path) === message.folder);
    if (!folder) return out('gone', 'That project is no longer in the list.');
    const where = spokenName(null, lastPart(folder.path), false).replace(/^A/, 'a');
    const no = folder.exists
      ? await startRefusal(assistant, folder.path)
      : 'that folder cannot be found';
    if (no) return out('refused', `I could not start ${where}: ${no}.`);
    let off = false;
    const still = () => {
      off = !this.#on(app);
      if (off) throw new Error('flights by voice was turned off');
    };
    try {
      // What + Flight does with a folder: the user's own defaults, and no worktree.
      const args = await newFlightArgs(this.#services, folder.path);
      const options = { ...(args.length ? { args } : {}), ...(text ? { prompt: text } : {}) };
      const flight = await startFlight({ registry, recent }, folder.path, options, {
        still,
        take: () => {},
      });
      const said = message.text === undefined ? '' : `: ${sayWords(message.text)}`;
      return out('done', `Started ${where}${said || '.'}`, flight);
    } catch (err) {
      if (off) return out('off', 'Flights by voice was turned off.');
      console.error('daemon: a start by voice failed:', err);
      return out('refused', `I could not start ${where}. Try it in FlightDirector.`);
    }
  }

  async #stop(flight: FlightInfo): Promise<Outcome> {
    const who = this.#who(flight);
    if (!turnRuns(flight.status)) return out('gone', `${who} is not working on anything.`, flight);
    return (await this.#services.registry.interruptTurn(flight.id))
      ? out('done', `Stopped what ${who} was doing. It stays open.`, flight)
      : out('unsure', `${who} did not stop. Open it to see.`, flight);
  }

  #end(flight: FlightInfo): Outcome {
    const who = this.#who(flight);
    this.#services.registry.stop(flight.id);
    const later = flight.hasConversation ? ' You can resume it in FlightDirector.' : '';
    return out('done', `Ended ${who}.${later}`, flight);
  }

  /** "Never mind": only the last thing this app passed on, and only while it can be taken back. */
  async #undo(app: string, message: Ask<'undo'>): Promise<Outcome> {
    const { registry } = this.#services;
    const last = this.#last.get(app);
    if (last?.id !== message.of) return out('gone', 'There is nothing to take back.');
    this.#last.delete(app);
    if (last.do === 'start') {
      const { result, flight: id } = await last.started;
      const flight = id === null ? undefined : registry.find(id);
      if (result !== 'done' || !flight || flight.exit) {
        return out('gone', 'There is nothing to take back.');
      }
      const who = this.#who(flight);
      const turns = flight.turns ?? 0;
      if (turns > 1 || (turns === 1 && !turnRuns(flight.status))) {
        return out('gone', `${who} has already done that. Say end it to end the flight.`, flight);
      }
      registry.stop(flight.id);
      return out('done', `Took it back. ${who} has ended.`, flight);
    }
    const flight = registry.find(last.flight);
    if (!flight || flight.exit) return out('gone', `${this.#who(flight)} has already ended.`);
    const who = this.#who(flight);
    if (registry.takeBack(flight.id, last.text)) {
      return out('done', `Took it back. ${who} does not get it.`, flight);
    }
    // A prompt just typed starts its turn a moment later: only then can that turn be stopped.
    await registry.promptSettled(flight.id);
    const now = registry.toldTurn(flight.id, last.text);
    if (now === 'with-others') {
      return out('gone', `It went in with other messages. Say stop ${who} to stop it.`, flight);
    }
    if (now === 'over') return out('gone', `${who} has already moved on.`, flight);
    return (await registry.interruptTurn(flight.id))
      ? out('done', `Took it back. ${who} has stopped.`, flight)
      : out('unsure', `${who} did not stop. Open it to see.`, flight);
  }

  #who(f: FlightInfo | undefined): string {
    return f
      ? spoken(f, this.#services.registry.list()).replace(/^A flight/, 'a flight')
      : 'that flight';
  }

  /** Whose it was, for the list. */
  #about(message: AppSteer): string {
    if (message.do === 'undo') return '';
    if (message.do === 'start') return ' a project';
    return ` ${this.#who(this.#services.registry.find(message.flight))}`;
  }
}

const shown = (text: string) => scrubSecrets(showHidden(text));
const out = (result: AppSteerResult, say: string, flight?: FlightInfo): Outcome => ({
  ...{ result, flight: flight?.id ?? null },
  say: say.replace(/^\p{Ll}/u, (c) => c.toUpperCase()),
});
