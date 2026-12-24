// The daemon's line to Electron main for connected apps (docs/SPEC.md, Connected apps; #691): main
// keeps each app's key in Windows' protected storage and, for acting alone, says which digits real
// keys typed. It goes over the daemon's own stdio, as window control does, never the environment or a socket.
import {
  AppHostAnswer,
  AppHostFront,
  type AppHostRequest,
  AppHostStopping,
  type AppProgram,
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

/** Whether one of FlightDirector's windows has the focus, if `line` says so. */
export function frontOf(line: string): boolean | null {
  if (!line.includes('"front"')) return null;
  try {
    return AppHostFront.safeParse(JSON.parse(line)).data?.front ?? null;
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
  watch(on: boolean): Promise<boolean>;
  /** Whether the digits field has the focus. */
  count(on: boolean): Promise<boolean>;
  /** Bring the board to the front, at a flight or as it is. */
  show(flight: string | null): Promise<boolean>;
  typed(): Promise<{ digits: string; madeUp: boolean; confirmed: boolean } | null>;
  /** Watch for presses of a real mouse button, or stop. */
  presses(on: boolean): Promise<boolean>;
  /** Whether one came just now that has not counted yet; null when it does not watch. */
  press(): Promise<boolean | null>;
  /** The program that holds the other end of a connection. */
  program(port: number, ours: number): Promise<AppProgram | null>;
  /** Whether a debugger is, or can be, on Electron main; true when it cannot be told. */
  debugged(): Promise<boolean>;
  tell(text: string): Promise<boolean>;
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
  async watch(on: boolean) {
    return (await this.#ask({ do: on ? 'watch' : 'unwatch' })) !== null;
  }
  async count(on: boolean) {
    return (await this.#ask({ do: 'count', on })) !== null;
  }
  async show(flight: string | null) {
    return (await this.#ask({ do: 'show', flight })) !== null;
  }
  async typed() {
    return (await this.#ask({ do: 'typed' }))?.typed ?? null;
  }
  async presses(on: boolean) {
    return (await this.#ask({ do: 'presses', on })) !== null;
  }
  async press() {
    return (await this.#ask({ do: 'press' }))?.press ?? null;
  }
  async program(port: number, ours: number) {
    return (await this.#ask({ do: 'program', port, ours }))?.program ?? null;
  }
  async debugged() {
    return (await this.#ask({ do: 'debugged' }))?.debugged ?? true;
  }
  async tell(text: string) {
    return (await this.#ask({ do: 'tell', text: text.slice(0, 300) })) !== null;
  }
}
