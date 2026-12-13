import { SIGN_IN_UNKNOWN, type SignInState } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  AUTH_STATUS_ARGS,
  authStatusProblem,
  parseAuthStatus,
  readAuthStatus,
  SignInWatch,
  unknownSignInLogger,
} from './sign-in.js';

describe('parseAuthStatus', () => {
  it('keeps whether it is signed in, how, and when it ends, and nothing about the account', () => {
    const state = parseAuthStatus(
      JSON.stringify({
        loggedIn: true,
        authMethod: 'claude.ai',
        apiProvider: 'firstParty',
        loginExpiresAt: '2026-12-08T13:59:46.847Z',
        email: 'jane@example.com',
        orgId: 'abc',
        orgName: 'Jane Doe Ltd',
        subscriptionType: 'max',
      }),
    );
    expect(state).toEqual({
      known: true,
      loggedIn: true,
      method: 'claude.ai',
      provider: 'firstParty',
      expiresAt: Date.parse('2026-12-08T13:59:46.847Z'),
    });
  });

  it('reads a signed-out answer', () => {
    expect(parseAuthStatus(JSON.stringify({ loggedIn: false, authMethod: 'none' }))).toEqual({
      ...SIGN_IN_UNKNOWN,
      known: true,
    });
  });

  it('has no end when Claude Code gives none, or gives one that is not a date', () => {
    expect(parseAuthStatus(JSON.stringify({ loggedIn: true })).expiresAt).toBeNull();
    expect(
      parseAuthStatus(JSON.stringify({ loggedIn: true, loginExpiresAt: 'soon' })).expiresAt,
    ).toBeNull();
  });

  it('drops a method that is not a plain word', () => {
    const state = parseAuthStatus(
      JSON.stringify({ loggedIn: true, authMethod: 'a b <c>', apiProvider: 'x'.repeat(40) }),
    );
    expect(state.method).toBeNull();
    expect(state.provider).toBeNull();
  });

  it.each(['', 'not json', '[]', 'null', '{"loggedIn":"yes"}'])('is unknown for %j', (out) => {
    expect(parseAuthStatus(out)).toEqual(SIGN_IN_UNKNOWN);
  });
});

describe('readAuthStatus', () => {
  it('is unknown when claude cannot be found, without throwing', async () => {
    const resolve = () => {
      throw new Error('claude was not found on PATH');
    };
    await expect(readAuthStatus('C:\\data', resolve)).resolves.toEqual(SIGN_IN_UNKNOWN);
  });

  it('says why it is unknown when claude cannot be found (#469)', async () => {
    const whys: (string | null)[] = [];
    const resolve = () => {
      throw new Error('not on PATH');
    };
    await readAuthStatus('C:\\data', resolve, (why) => whys.push(why));
    expect(whys).toEqual(['claude could not be found to ask its sign-in (not on PATH)']);
  });

  it('asks with the fixed arguments only', async () => {
    const asked: unknown[] = [];
    const resolve = (args: string[]) => {
      asked.push(args);
      throw new Error('stop here');
    };
    await readAuthStatus('C:\\data', resolve);
    expect(asked).toEqual([[...AUTH_STATUS_ARGS]]);
  });
});

describe('why the sign-in is unknown (#469)', () => {
  const signedIn = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' });

  it('names the reason, never the output', () => {
    expect(authStatusProblem(null, signedIn)).toBeNull();
    // Not signed in: it exits 1 and still prints JSON, which is an answer.
    expect(authStatusProblem({ code: 1 }, JSON.stringify({ loggedIn: false }))).toBeNull();
    expect(authStatusProblem({ killed: true, signal: 'SIGTERM' }, '')).toBe(
      'claude auth status timed out',
    );
    expect(authStatusProblem({ code: 'ENOENT' }, '')).toBe(
      'claude auth status could not run (ENOENT)',
    );
    expect(authStatusProblem({ code: 3 }, 'Error: something about user@example.com')).toBe(
      'claude auth status exited with 3 and printed no JSON',
    );
    expect(authStatusProblem(null, JSON.stringify({ account: 'x' }))).toBe(
      'claude auth status printed JSON with no loggedIn',
    );
  });

  it('logs a reason once until it changes', () => {
    const lines: string[] = [];
    const report = unknownSignInLogger((line) => lines.push(line));
    report('claude auth status timed out');
    report('claude auth status timed out');
    report(null);
    report('claude auth status timed out');
    expect(lines).toEqual([
      'daemon: the Claude Code sign-in is unknown: claude auth status timed out',
      'daemon: the Claude Code sign-in is unknown: claude auth status timed out',
    ]);
  });
});

describe('SignInWatch', () => {
  const state = (loggedIn: boolean): SignInState => ({ ...SIGN_IN_UNKNOWN, known: true, loggedIn });

  it('tells its listeners only of a change', async () => {
    const answers = [state(false), state(false), state(true)];
    const watch = new SignInWatch(async () => answers.shift() ?? state(true));
    const heard: SignInState[] = [];
    watch.onChange((s) => heard.push(s));
    await watch.check();
    await watch.check();
    await watch.check();
    expect(heard).toEqual([state(false), state(true)]);
    expect(watch.state()).toEqual(state(true));
  });

  it('reads once more for calls made during a read, not once for each', async () => {
    let reads = 0;
    let release: () => void = () => {};
    const watch = new SignInWatch(async () => {
      reads++;
      if (reads === 1) await new Promise<void>((r) => (release = r));
      return state(true);
    });
    const first = watch.check();
    void watch.check();
    void watch.check();
    release();
    await first;
    expect(reads).toBe(2);
  });

  it('is unknown when a read fails', async () => {
    const watch = new SignInWatch(async () => {
      throw new Error('boom');
    });
    await expect(watch.check()).resolves.toEqual(SIGN_IN_UNKNOWN);
  });
});
