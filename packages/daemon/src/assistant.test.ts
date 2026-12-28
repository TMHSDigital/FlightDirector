import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Settings, SIGN_IN_UNKNOWN, type SignInState } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ASSISTANT_OFF,
  type AssistantDeps,
  AssistantService,
  AssistantStore,
  RESUME_FAIL_MS,
} from './assistant.js';
import { FlightError, FlightRegistry, type PtyLike, type SpawnOptions } from './flights.js';
import { SignInWatch } from './sign-in.js';

const FOLDER = path.join(os.tmpdir(), 'Jane Doe', 'FlightDirector', 'assistant');
const SESSION = 'deadbeef-0000-4000-8000-000000000001';
const SIGNED_IN: SignInState = { ...SIGN_IN_UNKNOWN, known: true, loggedIn: true };
const SIGNED_OUT: SignInState = { ...SIGN_IN_UNKNOWN, known: true, loggedIn: false };

function setup(
  at: { settings?: Settings; signIn?: SignInState; session?: string; claudeMissing?: boolean } = {},
) {
  const clock = { now: 1000 };
  const spawned: SpawnOptions[] = [];
  const exits: ((code: number) => void)[] = [];
  const registry = new FlightRegistry(
    (options) => {
      spawned.push(options);
      let onExit: ((e: { exitCode: number }) => void) | undefined;
      const exit = (exitCode: number) => onExit?.({ exitCode });
      exits.push(exit);
      const pty: PtyLike = {
        pid: 1,
        onData: () => ({ dispose: () => {} }),
        onExit: (fn) => {
          onExit = fn;
          return { dispose: () => {} };
        },
        write: () => {},
        resize: () => {},
        kill: () => exit(1),
      };
      return pty;
    },
    { isDirectory: () => true, now: () => clock.now },
  );
  let settings = at.settings ?? {};
  let signInState = at.signIn ?? SIGNED_IN;
  const signIn = new SignInWatch(async () => signInState);
  const store = new AssistantStore(null);
  const made: string[] = [];
  const build = (more: Partial<AssistantDeps> = {}) =>
    new AssistantService({
      registry,
      settings: { get: async () => settings },
      signIn,
      store,
      folder: FOLDER,
      claudeMissing: at.claudeMissing,
      mkdir: async (folder) => made.push(folder),
      now: () => clock.now,
      ...more,
    });
  return {
    clock,
    spawned,
    exits,
    registry,
    signIn,
    store,
    made,
    build,
    /** A service whose store and sign-in are as `at` says, read as the daemon does at its start. */
    async ready() {
      if (at.session) await store.put({ sessionId: at.session });
      await signIn.check();
      return build();
    },
    setSettings: (next: Settings) => {
      settings = next;
    },
    setSignIn: (next: SignInState) => {
      signInState = next;
      return signIn.check();
    },
    /** Claude reports in: the flight leaves `starting`. */
    sessionStart: (id: string, sessionId = SESSION) =>
      registry.hook(id, { hook_event_name: 'SessionStart', session_id: sessionId }),
  };
}

/** The registry tells its listeners of an exit only once its terminal has taken the last write. */
const exited = (registry: FlightRegistry, id: string) =>
  vi.waitFor(() => {
    const flight = registry.list().find((f) => f.id === id);
    expect(flight === undefined || flight.exit !== null).toBe(true);
  });

describe('AssistantService', () => {
  it('starts with the app in its own folder, with its tools, when on and signed in', async () => {
    const t = setup();
    const assistant = await t.ready();
    await assistant.autoStart();
    expect(t.made).toEqual([FOLDER]);
    expect(t.spawned).toHaveLength(1);
    expect(t.spawned[0]).toMatchObject({ cwd: FOLDER, args: [], board: true });
    expect(assistant.flight()).toMatchObject({ role: 'assistant', name: 'Assistant', cwd: FOLDER });
    // Only once a run: after it exits it stays stopped.
    await assistant.autoStart();
    expect(t.spawned).toHaveLength(1);
  });

  it('starts with the permission mode and model chosen for it in Settings', async () => {
    const t = setup({
      settings: { assistant: { permissionMode: 'acceptEdits', model: 'opus' } },
      session: SESSION,
    });
    await (await t.ready()).autoStart();
    expect(t.spawned[0]?.args).toEqual([
      '--resume',
      SESSION,
      '--permission-mode',
      'acceptEdits',
      '--model',
      'opus',
    ]);
  });

  it("gives it the user's notes at each start, resumed too, and nothing for none (#697)", async () => {
    const t = setup({
      settings: { assistant: { notes: 'acme means one repo' } },
      session: SESSION,
    });
    const assistant = await t.ready();
    await assistant.autoStart();
    expect(t.spawned[0]).toMatchObject({
      args: ['--resume', SESSION],
      notes: 'acme means one repo',
    });
    t.setSettings({ assistant: { notes: 'acme means another' } });
    await assistant.restart();
    expect(t.spawned[1]?.notes).toBe('acme means another');
    t.setSettings({});
    await assistant.restart();
    expect(t.spawned[2]).not.toHaveProperty('notes');
  });

  it('starts with dictation only while its switch is on (#698)', async () => {
    const t = setup({ settings: { assistant: { voice: true } } });
    const assistant = await t.ready();
    await assistant.autoStart();
    expect(t.spawned[0]?.voice).toBe(true);
    expect(assistant.flight()?.voice).toBe(true);
    t.setSettings({});
    await assistant.restart();
    expect(t.spawned[1]).not.toHaveProperty('voice');
    expect(assistant.flight()).not.toHaveProperty('voice');
  });

  it('does not start when off, signed out, or without claude', async () => {
    for (const at of [
      { settings: { assistant: { enabled: false } } },
      { signIn: SIGNED_OUT },
      { claudeMissing: true },
    ]) {
      const t = setup(at);
      await (await t.ready()).autoStart();
      expect(t.spawned).toHaveLength(0);
    }
  });

  it('waits until the daemon can serve its hooks and tools', async () => {
    const t = setup();
    let listening = false;
    await t.signIn.check();
    const assistant = t.build({ canStart: () => listening });
    await assistant.autoStart();
    expect(t.spawned).toHaveLength(0);
    listening = true;
    await assistant.autoStart();
    expect(t.spawned).toHaveLength(1);
  });

  it('starts when the sign-in is not known, as any flight may', async () => {
    const t = setup({ signIn: SIGN_IN_UNKNOWN });
    await (await t.ready()).autoStart();
    expect(t.spawned).toHaveLength(1);
  });

  it('starts once Claude Code is signed in', async () => {
    const t = setup({ signIn: SIGNED_OUT });
    const assistant = await t.ready();
    await assistant.autoStart();
    expect(t.spawned).toHaveLength(0);
    await t.setSignIn(SIGNED_IN);
    await vi.waitFor(() => expect(t.spawned).toHaveLength(1));
    // A later change of the sign-in starts nothing more.
    await t.setSignIn({ ...SIGNED_IN, method: 'claude.ai' });
    await assistant.autoStart();
    expect(t.spawned).toHaveLength(1);
  });

  it('resumes its last conversation and keeps the session of a new one', async () => {
    const t = setup({ session: SESSION });
    const assistant = await t.ready();
    await assistant.autoStart();
    expect(t.spawned[0]?.args).toEqual(['--resume', SESSION]);

    const fresh = setup();
    const next = await fresh.ready();
    await next.autoStart();
    expect(fresh.spawned[0]?.args).toEqual([]);
    const id = next.flight()?.id as string;
    fresh.sessionStart(id);
    // A session with no conversation yet has nothing to resume.
    expect(await fresh.store.get()).toEqual({});
    fresh.registry.hook(id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
    await vi.waitFor(async () => expect(await fresh.store.get()).toEqual({ sessionId: SESSION }));
  });

  it('starts a new conversation once when the resume fails at once', async () => {
    const t = setup({ session: SESSION });
    const assistant = await t.ready();
    await assistant.autoStart();
    const first = assistant.flight()?.id as string;
    t.exits[0]?.(1);
    await vi.waitFor(() => expect(t.spawned).toHaveLength(2));
    expect(t.spawned[1]?.args).toEqual([]);
    // The record is kept until a new conversation replaces it: the failure may pass.
    expect(await t.store.get()).toEqual({ sessionId: SESSION });
    expect(t.registry.list().map((f) => f.id)).not.toContain(first);
    // The new one failing too is not tried again.
    const second = assistant.flight()?.id as string;
    t.exits[1]?.(1);
    await exited(t.registry, second);
    expect(t.spawned).toHaveLength(2);
  });

  it('leaves an exited Assistant stopped when it ran, was stopped, or ended late', async () => {
    // It ran: Claude reported in before the exit.
    const ran = setup({ session: SESSION });
    const a = await ran.ready();
    await a.autoStart();
    ran.sessionStart(a.flight()?.id as string);
    ran.exits[0]?.(1);
    await exited(ran.registry, a.flight()?.id as string);
    // The user stopped it while it was starting.
    const stopped = setup({ session: SESSION });
    const b = await stopped.ready();
    await b.autoStart();
    stopped.registry.stop(b.flight()?.id as string);
    await exited(stopped.registry, b.flight()?.id as string);
    // It sat at a prompt (trust this folder?) and ended much later.
    const late = setup({ session: SESSION });
    const c = await late.ready();
    await c.autoStart();
    late.clock.now += RESUME_FAIL_MS;
    late.exits[0]?.(1);
    await exited(late.registry, c.flight()?.id as string);
    for (const t of [ran, stopped, late]) {
      expect(t.spawned).toHaveLength(1);
      expect(await t.store.get()).toEqual({ sessionId: SESSION });
    }
  });

  it('starts once for two requests at once, and replaces an exited one', async () => {
    const t = setup();
    const assistant = await t.ready();
    const [one, two] = await Promise.all([assistant.start(), assistant.start()]);
    expect(one.id).toBe(two.id);
    expect(t.spawned).toHaveLength(1);
    // Running: the same flight again.
    expect((await assistant.start()).id).toBe(one.id);
    t.exits[0]?.(0);
    await exited(t.registry, one.id);
    const next = await assistant.start();
    expect(next.id).not.toBe(one.id);
    expect(t.registry.list().map((f) => f.id)).toEqual([next.id]);
  });

  it('refuses to start while off', async () => {
    const t = setup({ settings: { assistant: { enabled: false } } });
    const assistant = await t.ready();
    await expect(assistant.start()).rejects.toThrow(new FlightError(ASSISTANT_OFF));
    expect(t.spawned).toHaveLength(0);
  });

  it('stops and leaves the list when turned off, and starts when turned on', async () => {
    const t = setup();
    const assistant = await t.ready();
    await assistant.autoStart();
    const first = assistant.flight()?.id as string;
    await assistant.settingsChanged({ assistant: { enabled: false } });
    await vi.waitFor(() => expect(t.registry.list()).toEqual([]));
    await expect(assistant.start()).rejects.toThrow(ASSISTANT_OFF);
    // Saving other settings while it is on starts nothing.
    const other = setup();
    const quiet = await other.ready();
    await quiet.settingsChanged({ toastOnDone: true });
    expect(other.spawned).toHaveLength(0);

    await assistant.settingsChanged({});
    expect(t.spawned).toHaveLength(2);
    expect(assistant.flight()?.id).not.toBe(first);
  });

  it('never has two when turned off and on again before it has stopped', async () => {
    const t = setup();
    // A PTY that takes its time to die.
    const assistant = await t.ready();
    await assistant.autoStart();
    const first = assistant.flight()?.id as string;
    const off = assistant.settingsChanged({ assistant: { enabled: false } });
    const on = assistant.settingsChanged({});
    await Promise.all([off, on]);
    await vi.waitFor(() => {
      const list = t.registry.list();
      expect(list).toHaveLength(1);
      expect(list[0]?.id).not.toBe(first);
      expect(list[0]?.exit).toBeNull();
    });
    expect(t.registry.list().filter((f) => f.role === 'assistant')).toHaveLength(1);
  });

  it('is Limited on every run until the user says otherwise: the file alone never grants Full', async () => {
    const t = setup({ settings: { assistant: { mode: 'full' } } });
    const assistant = await t.ready();
    const changes: unknown[] = [];
    assistant.onLevel(() => changes.push(assistant.state()));
    expect(assistant.state()).toEqual({ level: 'limited', pending: false });
    await assistant.autoStart();
    // Full was on when the app last closed (or something wrote the file): it only waits.
    expect(assistant.level()).toBe('limited');
    expect(assistant.state()).toEqual({ level: 'limited', pending: true });
    expect(assistant.savedMode()).toBe('full');
    expect(changes).toEqual([{ level: 'limited', pending: true }]);
    // A settings save, whatever it holds, changes no level.
    await assistant.settingsChanged({ assistant: { mode: 'full' }, toastOnDone: true });
    expect(assistant.level()).toBe('limited');
    // The user keeps Full, in the app.
    assistant.setLevel('full');
    expect(assistant.state()).toEqual({ level: 'full', pending: false });
    await assistant.settingsChanged({});
    expect(assistant.level()).toBe('full');
    assistant.setLevel('limited');
    expect(assistant.state()).toEqual({ level: 'limited', pending: false });
    expect(assistant.savedMode()).toBeUndefined();
  });

  it('asks nothing after a restart when the last run was Limited', async () => {
    const t = setup();
    const assistant = await t.ready();
    await assistant.ready();
    expect(assistant.state()).toEqual({ level: 'limited', pending: false });
    // The file says Full only later (something wrote it): that is not the last run's choice.
    t.setSettings({ assistant: { mode: 'full' } });
    await assistant.autoStart();
    expect(assistant.state()).toEqual({ level: 'limited', pending: false });
  });

  it('does nothing once the daemon is quitting', async () => {
    const t = setup({ session: SESSION });
    const assistant = await t.ready();
    await assistant.autoStart();
    assistant.dispose();
    t.registry.shutdown();
    await new Promise((r) => setTimeout(r, 20));
    expect(t.spawned).toHaveLength(1);
  });
});

describe('assistant.json (#536)', () => {
  const SESSION = '1b2c3d4e-0000-4000-8000-000000000001';

  it('keeps the session and the answers when each is saved, however close together', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd-assistant-'));
    try {
      const store = new AssistantStore(path.join(dir, 'assistant.json'));
      await Promise.all([
        store.merge({ sessionId: SESSION }),
        store.merge({ followUps: [{ key: 'f:a', decision: 'leave' }] }),
      ]);
      expect(await new AssistantStore(path.join(dir, 'assistant.json')).get()).toEqual({
        sessionId: SESSION,
        followUps: [{ key: 'f:a', decision: 'leave' }],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the session and the good answers of a file with a bad one', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd-assistant-'));
    try {
      const file = path.join(dir, 'assistant.json');
      await writeFile(
        file,
        JSON.stringify({
          sessionId: SESSION,
          followUps: [
            { key: 'f:a', decision: 'leave' },
            { key: '', decision: 'maybe' },
          ],
        }),
      );
      expect(await new AssistantStore(file).get()).toEqual({
        sessionId: SESSION,
        followUps: [{ key: 'f:a', decision: 'leave' }],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
