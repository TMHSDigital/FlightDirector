// Claude Code's sign-in (docs/SPEC.md, Signing in): read from `claude auth status --json`, a
// fixed claude command with a fixed argument list. Only whether it is signed in, how, and when it
// ends is kept: never a token, an email, or an organization, and Claude Code's credential files
// are never read.
import { execFile } from 'node:child_process';
import { SIGN_IN_UNKNOWN, SignInState } from '@fd/shared';
import { flightEnv } from './flight-env.js';
import type { FlightRegistry } from './flights.js';
import { resolveClaudeSpawn } from './resolve-claude.js';

/** The fixed arguments of the status query. */
export const AUTH_STATUS_ARGS = ['auth', 'status', '--json'] as const;
/** The fixed arguments of the sign-in flight. */
export const AUTH_LOGIN_ARGS = ['auth', 'login'] as const;

/** What `claude auth status --json` printed, as the board's state. Unknown when it is not that. */
export function parseAuthStatus(stdout: string): SignInState {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return SIGN_IN_UNKNOWN;
  }
  if (typeof json !== 'object' || json === null) return SIGN_IN_UNKNOWN;
  const raw = json as Record<string, unknown>;
  if (typeof raw.loggedIn !== 'boolean') return SIGN_IN_UNKNOWN;
  const word = (v: unknown) => {
    const parsed = SignInState.shape.method.safeParse(v);
    return parsed.success ? parsed.data : null;
  };
  const ends = typeof raw.loginExpiresAt === 'string' ? Date.parse(raw.loginExpiresAt) : Number.NaN;
  return {
    known: true,
    loggedIn: raw.loggedIn,
    method: raw.loggedIn ? word(raw.authMethod) : null,
    provider: raw.loggedIn ? word(raw.apiProvider) : null,
    expiresAt: raw.loggedIn && Number.isFinite(ends) ? Math.trunc(ends) : null,
  };
}

/** Run `claude auth status --json` and read it. Never throws: a failure is the unknown state. */
export function readAuthStatus(
  cwd: string,
  resolve: typeof resolveClaudeSpawn = resolveClaudeSpawn,
): Promise<SignInState> {
  return new Promise((done) => {
    let spec: ReturnType<typeof resolveClaudeSpawn>;
    try {
      spec = resolve([...AUTH_STATUS_ARGS], cwd);
    } catch {
      done(SIGN_IN_UNKNOWN);
      return;
    }
    // A .cmd shim comes back as cmd.exe with one command line, already quoted: passed as it is.
    const verbatim = typeof spec.args === 'string';
    execFile(
      spec.file,
      verbatim ? [spec.args as string] : (spec.args as string[]),
      {
        cwd,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
        maxBuffer: 256 * 1024,
        env: { ...flightEnv(process.env), NoDefaultCurrentDirectoryInExePath: '1' },
      },
      // `claude auth status` exits 1 when not signed in, and still prints its JSON.
      (_err, stdout) => done(parseAuthStatus(String(stdout ?? ''))),
    );
  });
}

/** How often the sign-in is read again on its own. */
export const SIGN_IN_CHECK_MS = 30 * 60 * 1000;

/**
 * The sign-in as last read: read when the daemon starts, every SIGN_IN_CHECK_MS, and whenever
 * `check` is called (a sign-in flight ended, a turn failed for want of one). Listeners hear only
 * a change.
 */
export class SignInWatch {
  #state: SignInState = SIGN_IN_UNKNOWN;
  #running: Promise<SignInState> | null = null;
  #again = false;
  readonly #read: () => Promise<SignInState>;
  readonly #listeners = new Set<(state: SignInState) => void>();

  constructor(read: () => Promise<SignInState>) {
    this.#read = read;
  }

  state(): SignInState {
    return this.#state;
  }

  onChange(listener: (state: SignInState) => void): void {
    this.#listeners.add(listener);
  }

  /** Read it now. One read at a time: a call during a read reads once more after it. */
  check(): Promise<SignInState> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false;
          const next = await this.#read().catch(() => SIGN_IN_UNKNOWN);
          if (JSON.stringify(next) !== JSON.stringify(this.#state)) {
            this.#state = next;
            for (const listener of this.#listeners) listener(next);
          }
        } while (this.#again);
        return this.#state;
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }

  /** Check now and every SIGN_IN_CHECK_MS; returns a function that stops it. */
  start(every = SIGN_IN_CHECK_MS): () => void {
    void this.check();
    const timer = setInterval(() => void this.check(), every);
    timer.unref?.();
    return () => clearInterval(timer);
  }
}

/**
 * Every window hears of a sign-in change; and the sign-in is read again when the sign-in flight
 * ends, or a turn fails for want of one.
 */
export function wireSignIn(registry: FlightRegistry, watch: SignInWatch): void {
  watch.onChange((state) => registry.announce({ type: 'sign-in', state }));
  const ended = new Set<string>();
  const signedOut = new Set<string>();
  registry.onChange(() => {
    let changed = false;
    const ids = new Set<string>();
    for (const f of registry.list()) {
      ids.add(f.id);
      if (f.signIn && f.exit && !ended.has(f.id)) {
        ended.add(f.id);
        changed = true;
      }
      if (f.signedOut && !signedOut.has(f.id)) {
        signedOut.add(f.id);
        changed = true;
      } else if (!f.signedOut) signedOut.delete(f.id);
    }
    for (const id of ended) if (!ids.has(id)) ended.delete(id);
    for (const id of signedOut) if (!ids.has(id)) signedOut.delete(id);
    if (changed) void watch.check();
  });
}
