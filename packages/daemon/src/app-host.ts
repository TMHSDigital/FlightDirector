// The daemon's line to Electron main for connected apps (docs/SPEC.md, Connected apps; #691): main
// keeps each app's key in Windows' protected storage. It
// goes over the daemon's own stdio, as window control does, never the environment or a socket.
import {
  AppHostAnswer,
  AppHostFront,
  AppHostPower,
  type AppHostRequest,
  AppHostSessionEnding,
  AppHostStopping,
} from '@fd/shared';

/** Why the daemon is about to stop, if `line` says so. */
export function stoppingWhy(line: string): 'quit' | 'update' | null {
  if (!line.includes('"stopping"')) return null;
  try {
    return AppHostStopping.safeParse(JSON.parse(line)).data?.why ?? null;
  } catch {
    return null;
  }
}

/** Whether `line` says that Windows is about to sign the user out (#713). */
export function sessionEnding(line: string): boolean {
  if (!line.includes('"session-ending"')) return false;
  try {
    return AppHostSessionEnding.safeParse(JSON.parse(line)).success;
  } catch {
    return false;
  }
}

/** Whether one of FlightDirector's windows has the focus, if `line` says so. */
export function frontOf(line: string): boolean | null {
  if (!line.includes('"front"')) return null;
  try {
    return AppHostFront.safeParse(JSON.parse(line)).data?.front ?? null;
  } catch {
    return null;
  }
}

/** Whether the PC is about to sleep (true) or awake again (false), if `line` says so (#721). */
export function asleepOf(line: string): boolean | null {
  if (!line.includes('"power"')) return null;
  try {
    return AppHostPower.safeParse(JSON.parse(line)).data?.asleep ?? null;
  } catch {
    return null;
  }
}

const TIMEOUT_MS = 10_000;
type Ask = AppHostRequest extends infer R
  ? R extends AppHostRequest
    ? Omit<R, 'type' | 'id'>
    : never
  : never;

/** What connected apps need of Electron main. Null: main is not there or could not do it. */
export interface AppHost {
  keys(): Promise<Record<string, string> | null>;
  keep(app: string, key: string): Promise<boolean>;
  forget(app: string): Promise<boolean>;
  /** Bring the board to the front, at a flight or as it is. */
  show(flight: string | null): Promise<boolean>;
}

export class AppHostBridge implements AppHost {
  readonly #send: (line: string) => void;
  readonly #timeoutMs: number;
  readonly #pending = new Map<number, (answer: AppHostAnswer | null) => void>();
  #next = 1;

  constructor(send: (line: string) => void, timeoutMs = TIMEOUT_MS) {
    this.#send = send;
    this.#timeoutMs = timeoutMs;
  }

  /** A line from Electron main; one that is not an answer to this is left to others. */
  receive(line: string): void {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return;
    }
    const answer = AppHostAnswer.safeParse(json);
    if (answer.success) this.#pending.get(answer.data.id)?.(answer.data);
  }

  #ask(ask: Ask): Promise<AppHostAnswer | null> {
    const id = this.#next++;
    return new Promise((resolve) => {
      const settle = (answer: AppHostAnswer | null) => {
        clearTimeout(timer);
        this.#pending.delete(id);
        resolve(answer?.ok ? answer : null);
      };
      const timer = setTimeout(() => settle(null), this.#timeoutMs);
      this.#pending.set(id, settle);
      try {
        this.#send(JSON.stringify({ type: 'app-host', id, ...ask }));
      } catch {
        settle(null);
      }
    });
  }

  async keys() {
    return (await this.#ask({ do: 'keys' }))?.keys ?? null;
  }
  async keep(app: string, key: string) {
    return (await this.#ask({ do: 'keep', app, key })) !== null;
  }
  async forget(app: string) {
    return (await this.#ask({ do: 'forget', app })) !== null;
  }
  async show(flight: string | null) {
    return (await this.#ask({ do: 'show', flight })) !== null;
  }
}
