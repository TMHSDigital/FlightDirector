import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  type CloneStatus,
  CreateMissionRequest,
  CreateMissionResponse,
  DaemonErrors,
  Diagnostics,
  FlightInfo,
  FlightList,
  ForgetMissionResponse,
  type HookPayload,
  landingBranch,
  MissionInfo,
  RecordingState,
  type ServerMessage,
  SIGN_IN_UNKNOWN,
  type SignInState,
} from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { AssistantService, AssistantStore } from './assistant.js';
import { ACT_TOOLS } from './assistant-acts.js';
import { AssistantAsks } from './assistant-asks.js';
import { TURN_LIMITS } from './assistant-limits.js';
import { AssistantLog } from './assistant-log.js';
import { ASSISTANT_TOOLS, planDigest } from './assistant-tools.js';
import { BOARD_TOOLS } from './board.js';
import type { CloneService } from './clone.js';
import { ErrorLog } from './diagnostics.js';
import { FileService } from './files.js';
import { FlightRegistry, type PtyLike, promptPaste } from './flights.js';
import { GitError, GitService, type RunGit } from './git.js';
import { hookTimes } from './hook-timing.js';
import { hookEventInHead } from './http-body.js';
import { LaunchStore, LayoutStore, SettingsStore } from './layouts.js';
import { MissionService } from './missions.js';
import { listenLocal } from './port.js';
import { PrCache } from './pr.js';
import { RecentStore } from './recent.js';
import { RepoDefaultsStore } from './repo-defaults.js';
import { ResumeLog, resumableRecords } from './resume.js';
import { pageErrorLine } from './routes/app.js';
import {
  answerPermission,
  assistantHookAnswer,
  mcpAnswerIsError,
  mcpFailureText,
  missionHookAnswer,
} from './routes/hooks.js';
import { answerFailure, createDaemonServer, FIXED_ROUTE_METHODS, traceRequest } from './server.js';
import { SignInWatch } from './sign-in.js';
import { trace } from './trace.js';
import { UsageStore } from './usage.js';
import { WorktreeRepoStore, WorktreeService } from './worktrees.js';
import { WS_OPTIONS } from './ws-server.js';

const TOKEN = 't'.repeat(64);
let base: string;
let close: () => Promise<void>;
let registry: FlightRegistry;
let spawnedArgs: string[][];
let dataDir: string;
let isDir: boolean;
/** The folder check, when a test answers it itself; `isDir` at once otherwise. */
let folderCheck: (() => Promise<boolean>) | null;
let spawnError: Error | null;
/** Each spawned flight's own hook token, by flight id. */
let hookTokens: Map<string, string>;
/** The daemon errors the diagnostics report draws on. */
let errorLog: ErrorLog;

const SESSION = 'deadbeef-0000-4000-8000-000000000001';
// A resumable flight from the previous run. Its folder only needs to be absolute; the test
// registry accepts any directory.
const previous = {
  id: 'old-1',
  cwd: path.join(os.tmpdir(), 'Jane Doe', 'repo'),
  args: ['--model', 'opus'],
  sessionId: SESSION,
  savedAt: 1,
  // Every setting a resumed flight keeps, so a resume path that drops one fails.
  muted: true,
  name: 'old api',
  color: '#abcdef',
  worktree: {
    repo: path.join(os.tmpdir(), 'Jane Doe', 'main'),
    path: path.join(os.tmpdir(), 'Jane Doe', 'repo'),
    branch: 'flight/old-api',
  },
};

// The one folder the fake git below finds in no repo.
const NOT_A_REPO = path.join(os.tmpdir(), 'Jane Doe', 'not a repo');

// The git routes only need to reach GitService; its git output is faked here (git.test.ts runs
// the real thing). Every flight's folder is "a repo" at that folder, on main, with no changes.
// Worktrees run real git, against a temporary repo, since removing one can delete work.
const fakeGit: RunGit = async (cwd, args) => {
  if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
    if (cwd === NOT_A_REPO) throw new Error('fatal: not a git repository');
    return `${cwd}\n`;
  }
  if (args[0] === 'status') return ['# branch.oid abc', '# branch.head main', ''].join('\0');
  if (args[0] === 'rev-parse') throw new Error('no such ref');
  if (args[0] === 'cat-file' && args[1] === '-s') return '3\n';
  if (args[0] === 'cat-file') return 'old';
  return '';
};

const PR = {
  number: 7,
  title: 'feat: panel',
  url: 'https://github.com/acme/app/pull/7',
  state: 'OPEN' as const,
  isDraft: false,
  reviewDecision: null,
  checks: [{ name: 'test', state: 'pass' as const }],
};

const idlePty: PtyLike = {
  pid: 1,
  onData: () => ({ dispose: () => {} }),
  onExit: () => ({ dispose: () => {} }),
  write: () => {},
  resize: () => {},
  kill: () => {},
};
/**
 * Like idlePty, but exits (code 1, as a killed ConPTY does) when killed, records what it is sent,
 * and can print output.
 */
function killablePty() {
  let onExit: ((e: { exitCode: number }) => void) | undefined;
  let onData: ((data: string) => void) | undefined;
  const writes: string[] = [];
  const sizes: [number, number][] = [];
  const pty: PtyLike = {
    ...idlePty,
    onData: (fn) => {
      onData = fn;
      return { dispose: () => {} };
    },
    onExit: (fn) => {
      onExit = fn;
      return { dispose: () => {} };
    },
    write: (data) => {
      writes.push(String(data));
    },
    resize: (cols, rows) => {
      sizes.push([cols, rows]);
    },
    kill: () => onExit?.({ exitCode: 1 }),
  };
  return Object.assign(pty, { writes, sizes, print: (data: string) => onData?.(data) });
}
let ptys: ReturnType<typeof killablePty>[];

let missions: MissionService;
/** What the Assistant asks the user, and what it has done (#393). */
let asks: AssistantAsks;
let assistantLog: AssistantLog;
/** What `claude auth status` answers, and how often it was asked (#335). */
let signInState: SignInState;
let signInReads: number;
/** What git reports in a member's worktree after its turn (the ownership check); nothing unless set. */
let memberGit: RunGit;
/** The clone service the /clone routes get (#342): records what was asked, never runs git. */
let cloneService: CloneService;
let cloneStarts: unknown[];
let cloneCancels: string[];
let cloneRow: CloneStatus;

beforeEach(async () => {
  missions = new MissionService(null, null);
  signInState = { ...SIGN_IN_UNKNOWN, known: true };
  signInReads = 0;
  memberGit = async () => '';
  spawnedArgs = [];
  hookTokens = new Map();
  errorLog = new ErrorLog();
  ptys = [];
  isDir = true;
  folderCheck = null;
  spawnError = null;
  registry = new FlightRegistry(
    ({ args, flightId, hookToken }) => {
      if (spawnError) throw spawnError;
      spawnedArgs.push(args);
      hookTokens.set(flightId, hookToken);
      const pty = killablePty();
      ptys.push(pty);
      return pty;
    },
    { isDirectory: () => (folderCheck ? folderCheck() : isDir) },
  );
  dataDir = await mkdtemp(path.join(os.tmpdir(), 'fd server '));
  cloneStarts = [];
  cloneCancels = [];
  cloneRow = {
    id: 'clone-1',
    state: 'cloning',
    phase: null,
    percent: null,
    path: path.join(dataDir, 'code', 'app'),
    error: null,
  };
  cloneService = {
    start: async (input: unknown) => {
      cloneStarts.push(input);
      return cloneRow;
    },
    status: (id: string) => (id === cloneRow.id ? cloneRow : null),
    cancel: async (id: string) => {
      cloneCancels.push(id);
      if (id !== cloneRow.id) return null;
      cloneRow = { ...cloneRow, state: 'cancelled' };
      return cloneRow;
    },
  } as unknown as CloneService;
  const flightsFile = path.join(dataDir, 'flights.json');
  await writeFile(flightsFile, JSON.stringify([previous]));
  const resume = await ResumeLog.open(flightsFile);
  const settings = new SettingsStore(null);
  asks = new AssistantAsks();
  assistantLog = new AssistantLog(null);
  const signIn = new SignInWatch(async () => {
    signInReads++;
    return signInState;
  });
  const server = createDaemonServer(TOKEN, {
    registry,
    clones: cloneService,
    layouts: new LayoutStore(null),
    resume,
    git: new GitService(fakeGit, new PrCache(async () => ({ pr: PR }))),
    settings,
    files: new FileService(
      new GitService(fakeGit),
      fakeGit,
      undefined,
      undefined,
      undefined,
      async (cwd, args) => ({ stdout: await fakeGit(cwd, args), cut: false }),
    ),
    launches: new LaunchStore(null),
    worktrees: new WorktreeService(new GitService()),
    worktreeRepos: new WorktreeRepoStore(path.join(dataDir, 'worktree-repos.json')),
    recent: new RecentStore(path.join(dataDir, 'recent.json')),
    repoDefaults: new RepoDefaultsStore(path.join(dataDir, 'repo-defaults.json')),
    missions,
    ownershipGit: (cwd, args) => memberGit(cwd, args),
    preflight: { missing: ['gh'] },
    issues: async (root) => [{ number: 3, title: `in ${path.basename(root)}` }],
    signIn,
    signInFolder: dataDir,
    assistant: new AssistantService({
      registry,
      settings,
      signIn,
      store: new AssistantStore(null),
      folder: path.join(dataDir, 'assistant'),
    }),
    asks,
    assistantLog,
    diagnostics: {
      appVersion: '1.5.3',
      errors: errorLog,
      startedAt: Date.now(),
      versionOf: async (tool) => (tool === 'git' ? '2.47.1' : null),
    },
  });
  base = `http://127.0.0.1:${await listenLocal(server)}`;
  close = () => new Promise((r) => server.close(() => r()));
});
afterEach(async () => {
  await close();
  await rm(dataDir, { recursive: true, force: true });
});

/**
 * A folder that is slow to answer (a network path): every check waits until the test answers,
 * so requests can be held at it together. Checks after the answer are answered at once.
 */
function slowFolder() {
  const waiting: ((is: boolean) => void)[] = [];
  folderCheck = () => new Promise((resolve) => waiting.push(resolve));
  return {
    asked: () => waiting.length,
    answer: () => {
      folderCheck = null;
      for (const resolve of waiting.splice(0)) resolve(true);
    },
  };
}

function call(method: string, path: string, body?: unknown, token = TOKEN) {
  return fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('POST /status-line/<flight> (#640)', () => {
  it("keeps the plan's usage windows from a flight's status line, and answers its line", async () => {
    const flight = registry.create(previous.cwd);
    const own = hookTokens.get(flight.id) ?? '';
    const soon = Math.floor(Date.now() / 1000) + 3600;
    const input = {
      session_id: 'kept nowhere',
      workspace: { current_dir: previous.cwd },
      rate_limits: {
        five_hour: { used_percentage: 23.5, resets_at: soon },
        seven_day: { used_percentage: 81, resets_at: soon + 86_400 },
      },
    };
    const res = await call('POST', `/status-line/${flight.id}`, input, own);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('Plan usage: Weekly 81%, 5-hour 24%');
    // Never with another flight's token or the app's.
    expect((await call('POST', `/status-line/${flight.id}`, input)).status).toBe(401);
    // Input with no windows (an API key, the first reply not in yet) keeps the last reading.
    const plain = await call('POST', `/status-line/${flight.id}`, { model: {} }, own);
    expect(await plain.text()).toBe('Plan usage: Weekly 81%, 5-hour 24%');
  });

  it('leaves its answer to new numbers for the other flights, and to nothing else (#779)', async () => {
    const flight = registry.create(previous.cwd);
    const own = hookTokens.get(flight.id) ?? '';
    const kept = vi.spyOn(UsageStore.prototype, 'keepLine');
    const soon = Math.floor(Date.now() / 1000) + 3600;
    const windows = { five_hour: { used_percentage: 24, resets_at: soon } };
    await call('POST', `/status-line/${flight.id}`, { model: {} }, own);
    expect(kept).not.toHaveBeenCalled();
    await call('POST', `/status-line/${flight.id}`, { rate_limits: windows }, own);
    expect(kept).toHaveBeenCalledWith(expect.stringMatching(/5-hour 24%/), expect.any(Number));
    kept.mockRestore();
  });
});

describe('layouts API', () => {
  it('stores and returns the layouts state', async () => {
    expect(await (await call('GET', '/layouts')).json()).toEqual({ last: null, saved: [] });
    const state = { last: { grid: {} }, saved: [{ name: 'Two up', layout: { grid: {} } }] };
    expect((await call('PUT', '/layouts', state)).status).toBe(200);
    expect(await (await call('GET', '/layouts')).json()).toEqual(state);
  });

  it('rejects invalid bodies, wrong methods, and a bad token', async () => {
    expect((await call('PUT', '/layouts', { last: 1, saved: [] })).status).toBe(400);
    expect((await call('POST', '/layouts', {})).status).toBe(405);
    expect((await call('GET', '/nope')).status).toBe(404);
    expect((await call('GET', '/layouts', undefined, 'x'.repeat(64))).status).toBe(401);
  });

  it('answers 405, naming the methods it takes, for every fixed path asked another way (#327)', async () => {
    const paths = Object.keys(FIXED_ROUTE_METHODS);
    expect(paths).toEqual(expect.arrayContaining(['/missions', '/git/branches', '/clone']));
    for (const [route, methods] of Object.entries(FIXED_ROUTE_METHODS)) {
      const wrong = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].find((m) => !methods.includes(m));
      const res = await call(wrong as string, route, wrong === 'GET' ? undefined : {});
      expect(res.status, `${wrong} ${route}`).toBe(405);
      expect(res.headers.get('allow')).toBe(methods.join(', '));
    }
  });
});

describe('repo defaults API (#511)', () => {
  const shop = path.join(os.tmpdir(), 'Jane Doe', 'Work Repos', 'shop');

  it('keeps one repo at a time, by its root, and lists the repos used beside them', async () => {
    const used = path.join(os.tmpdir(), 'Jane Doe', 'Work Repos', 'api');
    writeFileSync(path.join(dataDir, 'recent.json'), JSON.stringify([used, NOT_A_REPO]));
    expect(await (await call('GET', '/repo-defaults')).json()).toEqual({ repos: [], used: [used] });
    const defaults = {
      base: 'develop',
      worktreeRoot: path.join(os.tmpdir(), 'Jane Doe', 'trees'),
      testCommand: 'pnpm test',
      cap: 3,
      mode: 'acceptEdits',
      instructions: 'Keep the public API stable.',
    };
    const set = await call('PUT', '/repo-defaults', { repo: shop, defaults });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ repos: [{ repo: shop, ...defaults }] });
    const found = await call('GET', `/repo-defaults/for?folder=${encodeURIComponent(shop)}`);
    expect(await found.json()).toEqual(defaults);
    const none = await call('GET', `/repo-defaults/for?folder=${encodeURIComponent(NOT_A_REPO)}`);
    expect(await none.json()).toEqual({});
    // Saved in the app's data folder, never in the repo.
    expect(JSON.parse(readFileSync(path.join(dataDir, 'repo-defaults.json'), 'utf8'))).toEqual({
      repos: [{ repo: shop, ...defaults }],
    });
    expect(await (await call('GET', '/repo-defaults')).json()).toEqual({
      repos: [{ repo: shop, ...defaults }],
      used: [used],
    });
    const removed = await call('DELETE', `/repo-defaults?repo=${encodeURIComponent(shop)}`);
    expect(await removed.json()).toEqual({ repos: [] });
  });

  it("refuses bad input, a folder in no repo, and every token but the app's", async () => {
    const bad = [
      { repo: 'relative', defaults: {} },
      { repo: shop, defaults: { cap: 0 } },
      { repo: shop, defaults: { instructions: 'x'.repeat(4001) } },
      { repo: shop, defaults: { mode: 'bypassPermissions' } },
      { repo: shop, defaults: { unknown: true } },
      { repo: NOT_A_REPO, defaults: { cap: 2 } },
    ];
    for (const body of bad) {
      expect((await call('PUT', '/repo-defaults', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await call('DELETE', '/repo-defaults')).status).toBe(400);
    expect((await call('GET', '/repo-defaults/for?folder=relative')).status).toBe(400);
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const body = { repo: shop, defaults: { cap: 2 } };
    expect((await call('GET', '/repo-defaults', undefined, own)).status).toBe(401);
    expect((await call('PUT', '/repo-defaults', body, own)).status).toBe(401);
    expect((await call('DELETE', `/repo-defaults?repo=${shop}`, undefined, own)).status).toBe(401);
    expect((await call('GET', `/repo-defaults/for?folder=${shop}`, undefined, own)).status).toBe(
      401,
    );
    expect(await (await call('GET', '/repo-defaults')).json()).toMatchObject({ repos: [] });
  });
});

describe('the Assistant flight (#392)', () => {
  it('stops what it does and keeps its session: its asks go, and its calls do nothing (#694)', async () => {
    expect((await call('POST', '/assistant/interrupt')).status).toBe(409);
    const { id } = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(id) as string;
    expect((await call('POST', '/assistant/interrupt', undefined, own)).status).toBe(401);
    const hook = (payload: object) => registry.hook(id, payload as HookPayload);
    hook({ hook_event_name: 'SessionStart' });
    // At rest there is nothing to stop.
    expect((await call('POST', '/assistant/interrupt')).status).toBe(200);
    hook({ hook_event_name: 'UserPromptSubmit' });
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then((r) => r.json());
    const asked = tool('ask_user', { what: 'Go on?', why: 'a test' });
    await vi.waitFor(() => expect(asks.cards()).toHaveLength(1));
    const stopping = call('POST', '/assistant/interrupt');
    await vi.waitFor(() => expect(asks.cards()).toHaveLength(0));
    expect((await asked).result.isError).toBe(true);
    // One that still comes in as the turn ends does nothing either.
    expect(JSON.stringify(await tool('app_status', {}))).toContain('the user stopped this turn');
    hook({ hook_event_name: 'Interrupt', source: 'user', reason: 'stop' });
    expect((await stopping).status).toBe(200);
    expect(registry.info(id)).toMatchObject({
      status: 'idle',
      exit: null,
      work: { note: 'You stopped it.' },
    });
    // The next turn's calls work again.
    hook({ hook_event_name: 'UserPromptSubmit' });
    expect(JSON.stringify(await tool('app_status', {}))).not.toContain('stopped this turn');
  });

  it('starts no more of a batch once the user stops it (#694)', async () => {
    const { id } = await (await call('POST', '/assistant/start')).json();
    registry.hook(id, { hook_event_name: 'SessionStart' });
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    const disk = slowFolder();
    const params = {
      name: 'start_launch',
      arguments: {
        flights: ['one', 'two', 'three'].map((name) => ({ folder: path.resolve(name) })),
        why: 'a test',
      },
    };
    const batch = call(
      'POST',
      `/mcp/${id}`,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params },
      hookTokens.get(id) as string,
    ).then((r) => r.json());
    await vi.waitFor(() => expect(disk.asked()).toBeGreaterThan(0));
    const stopping = call('POST', '/assistant/interrupt');
    await vi.waitFor(() => expect(registry.info(id).work?.doing).toBe('Stopping'));
    disk.answer();
    expect(JSON.stringify(await batch)).toContain('the user stopped this turn');
    // The one in hand may finish; none after it starts.
    expect(registry.list().filter((f) => f.id !== id).length).toBeLessThanOrEqual(1);
    registry.hook(id, { hook_event_name: 'Interrupt', source: 'user', reason: 'stop' });
    expect((await stopping).status).toBe(200);
  });

  it('repeats a quick action only as the user sets it, and keeps it through a settings save', async () => {
    expect(await (await call('GET', '/assistant/repeat')).json()).toMatchObject({
      repeat: null,
      pending: null,
    });
    // Only with the app's token, and only an action that can repeat.
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    expect(
      (await call('POST', '/assistant/repeat', { action: 'needs-me', minutes: 15 }, own)).status,
    ).toBe(401);
    expect(
      (await call('POST', '/assistant/repeat', { action: 'mission', minutes: 15 })).status,
    ).toBe(400);
    expect(
      (await call('POST', '/assistant/repeat', { action: 'needs-me', minutes: 5 })).status,
    ).toBe(400);
    const set = await call('POST', '/assistant/repeat', { action: 'needs-me', minutes: 15 });
    expect(await set.json()).toMatchObject({ repeat: { action: 'needs-me', minutes: 15 } });
    expect(await (await call('GET', '/settings')).json()).toEqual({
      assistant: { repeat: { action: 'needs-me', minutes: 15 } },
    });
    // A save of something else keeps it, and a save cannot set or change one.
    await call('PUT', '/settings', { toastOnDone: true });
    await call('PUT', '/settings', {
      toastOnDone: true,
      assistant: { repeat: { action: 'today', minutes: 60 } },
    });
    expect(await (await call('GET', '/settings')).json()).toEqual({
      toastOnDone: true,
      assistant: { repeat: { action: 'needs-me', minutes: 15 } },
    });
    // The Assistant cannot reach it through set_settings either.
    const stopped = await call('DELETE', '/assistant/repeat');
    expect(await stopped.json()).toMatchObject({ repeat: null });
    expect(await (await call('GET', '/settings')).json()).toEqual({ toastOnDone: true });
    expect((await call('POST', '/assistant/repeat/resume')).status).toBe(200);
    expect((await call('POST', '/assistant/repeat/confirm', { keep: 'yes' })).status).toBe(400);
  });

  const assistants = () => registry.list().filter((f) => f.role === 'assistant');

  it('starts on request, once, in its own folder with its tools', async () => {
    const res = await call('POST', '/assistant/start');
    expect(res.status).toBe(201);
    const flight = await res.json();
    expect(flight).toMatchObject({ role: 'assistant', name: 'Assistant' });
    expect(flight.cwd).toBe(path.join(dataDir, 'assistant'));
    // Running already: the same flight, and no second one.
    const again = await call('POST', '/assistant/start');
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(flight.id);
    expect(assistants()).toHaveLength(1);
    // It is not one of the flights saved for the resume banner.
    registry.hook(flight.id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
    expect(resumableRecords(registry.list(), 1)).toEqual([]);
    // Once it has exited, only Start Assistant brings it back, never a flight's own routes.
    ptys.at(-1)?.kill();
    await vi.waitFor(() => expect(registry.info(flight.id).exit).not.toBeNull());
    for (const how of ['resume', 'restart']) {
      const res = await call('POST', `/flights/${flight.id}/${how}`);
      expect([how, res.status]).toEqual([how, 409]);
      expect((await res.json()).error).toMatch(/Start Assistant/);
    }
    expect(assistants().map((f) => f.id)).toEqual([flight.id]);
  });

  it('follows its switch in Settings: off stops it and refuses a start, on starts it', async () => {
    await call('POST', '/assistant/start');
    expect((await call('PUT', '/settings', { assistant: { enabled: false } })).status).toBe(200);
    await vi.waitFor(() => expect(assistants()).toEqual([]));
    const refused = await call('POST', '/assistant/start');
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/turned off in Settings/);
    expect((await call('PUT', '/settings', {})).status).toBe(200);
    await vi.waitFor(() => expect(assistants()).toHaveLength(1));
  });
});

describe('Assistant asks (#393)', () => {
  it('are answered only by the user, through the app, once', async () => {
    const flight = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(flight.id) as string;
    const asked = asks.ask('Close the flight api', 'It finished.');
    const [card] = await (await call('GET', '/assistant/asks')).json();
    expect(card).toMatchObject({ what: 'Close the flight api', why: 'It finished.' });
    const answer = `/assistant/asks/${card.id}`;
    // The Assistant's own token opens its hooks and its tools, never this.
    expect((await call('POST', answer, { allow: true }, own)).status).toBe(401);
    expect((await call('GET', '/assistant/asks', undefined, own)).status).toBe(401);
    expect(asks.cards()).toHaveLength(1);
    expect((await call('POST', answer, { allow: 'yes' })).status).toBe(400);
    expect((await call('POST', answer, { allow: true })).status).toBe(200);
    expect(await asked).toBe('allow');
    expect((await call('POST', answer, { allow: false })).status).toBe(404);
    expect(await (await call('GET', '/assistant/asks')).json()).toEqual([]);
  });

  it('acts through its tools: a prompt is typed, and a close waits for the user', async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then(
        async (res) =>
          (await res.json()).result as { isError?: boolean; content: { text: string }[] },
      );

    const api = registry.create(previous.cwd, { name: 'api' });
    const pty = ptys.at(-1);
    // Starting: it could be showing the trust prompt, so nothing is typed.
    expect((await tool('prompt_flight', { flight: api.id, text: 'Run the tests.' })).isError).toBe(
      true,
    );
    registry.hook(api.id, { hook_event_name: 'SessionStart', session_id: SESSION });
    expect((await tool('prompt_flight', { flight: api.id, text: '/permissions' })).isError).toBe(
      true,
    );
    expect(pty?.writes.join('')).toBe('');
    const typed = await tool('prompt_flight', { flight: api.id, text: 'Run the tests.' });
    expect(typed.isError).toBeUndefined();
    expect(pty?.writes.join('')).toContain('Run the tests.');
    // A flight that needs the user is theirs to answer.
    registry.hook(api.id, {
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
    });
    expect(registry.info(api.id).status).toBe('needs-you');
    expect((await tool('prompt_flight', { flight: api.id, text: 'yes' })).isError).toBe(true);

    // Stopping a flight that waits on the user asks first, in Full too (#557).
    const stopping = tool('stop_flight', { flight: api.id });
    await vi.waitFor(() => expect(asks.cards()).toHaveLength(1));
    expect(
      (await call('POST', `/assistant/asks/${asks.cards()[0]?.id}`, { allow: true })).status,
    ).toBe(200);
    expect((await stopping).isError).toBeUndefined();
    await vi.waitFor(() => expect(registry.info(api.id).exit).not.toBeNull());
    // Close: held until the user answers its card, through the app.
    const closing = tool('close_flight', { flight: api.id, why: 'It is finished.' });
    await vi.waitFor(() => expect(asks.cards()).toHaveLength(1));
    expect(registry.list().map((f) => f.id)).toContain(api.id);
    expect(
      (await call('POST', `/assistant/asks/${asks.cards()[0]?.id}`, { allow: true })).status,
    ).toBe(200);
    expect((await closing).isError).toBeUndefined();
    expect(registry.list().map((f) => f.id)).not.toContain(api.id);
    expect(assistantLog.memory().map((l) => l.tool)).toEqual([
      'prompt_flight',
      'prompt_flight',
      'prompt_flight',
      'prompt_flight',
      'stop_flight',
      'stop_flight',
      'close_flight',
      'close_flight',
    ]);
    // No other flight has these tools.
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' };
    const member = registry.create(previous.cwd, { constellation, task: 'Add refunds.' });
    const theirs = await call(
      'POST',
      `/mcp/${member.id}`,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'stop_flight', arguments: { flight: assistant.id } },
      },
      hookTokens.get(member.id) as string,
    );
    expect((await theirs.json()).result.content[0].text).toBe('Unknown tool: stop_flight');
    expect(registry.info(assistant.id).exit).toBeNull();
  });

  it("cannot change the settings with its own token, nor reach the app's files from its session", async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const full = { assistant: { mode: 'full' } };
    expect((await call('PUT', '/settings', full, own)).status).toBe(401);
    expect((await call('GET', '/settings', undefined, own)).status).toBe(401);
    expect(await (await call('GET', '/settings')).json()).toEqual({});
    // Its own PreToolUse hook refuses a write to the app's data, and the log says it tried.
    const hook = (tool_input: object, tool_name = 'Write') =>
      call(
        'POST',
        `/hooks/${assistant.id}`,
        { hook_event_name: 'PreToolUse', tool_name, tool_input },
        own,
      ).then((res) => res.json());
    const refused = await hook({ file_path: path.join(dataDir, 'settings.json') });
    expect(refused.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(
      (await hook({ command: 'echo x > ..\\settings.json' }, 'Bash')).hookSpecificOutput,
    ).toBeDefined();
    expect(await hook({ file_path: path.join(dataDir, 'assistant', 'notes.md') })).toEqual({});
    expect(assistantLog.memory().map((l) => l.outcome)).toEqual(['refused', 'refused']);
    // Any other flight's writes are its own business.
    const other = registry.create(previous.cwd);
    const theirs = await call(
      'POST',
      `/hooks/${other.id}`,
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: path.join(dataDir, 'settings.json') },
      },
      hookTokens.get(other.id) as string,
    );
    expect(await theirs.json()).toEqual({});
  });

  it('keeps a turn the repeat started at Limited, through hooks its own token posts', async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const hook = (hook_event_name: string) =>
      call('POST', `/hooks/${assistant.id}`, { hook_event_name }, own);
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then(async (res) => (await res.json()).result as { isError?: boolean });
    const fontSize = { settings: { terminalFontSize: 16 } };
    await hook('SessionStart');
    expect((await call('POST', '/assistant/level', { level: 'full' })).status).toBe(200);
    expect((await tool('set_settings', fontSize)).isError).toBeUndefined();
    // The repeat types to it: from then on it is at Limited.
    expect((await call('POST', '/assistant/repeat', { action: 'today', minutes: 15 })).status).toBe(
      200,
    );
    await vi.waitFor(
      async () => {
        const log = (await (await call('GET', '/assistant/log')).json()) as { text: string }[];
        expect(log.some((l) => l.text.startsWith('Typed'))).toBe(true);
      },
      { timeout: 5000 },
    );
    await hook('UserPromptSubmit');
    expect((await tool('set_settings', fontSize)).isError).toBe(true);
    // A prompt the user sends while it works joins the turn (#694), or is queued: neither ends it
    // (#474).
    const joins = await call('POST', '/prompt', { flightIds: [assistant.id], prompt: 'hi' });
    expect((await joins.json()).sent).toEqual([assistant.id]);
    expect((await tool('set_settings', fontSize)).isError).toBe(true);
    const held = { flightIds: [assistant.id], prompt: 'later', hold: true };
    expect((await (await call('POST', '/prompt', held)).json()).queued).toEqual([assistant.id]);
    expect((await tool('set_settings', fontSize)).isError).toBe(true);
    await call('DELETE', `/flights/${assistant.id}/queued`);
    await hook('UserPromptSubmit');
    expect((await tool('set_settings', fontSize)).isError).toBe(true);
    // A Stop posted with its own token, in the middle of the turn, does not end it.
    await hook('Stop');
    expect((await tool('set_settings', fontSize)).isError).toBe(true);
    // The user sends it a prompt from the app: the turns from here on are theirs, at Full.
    expect(
      (await call('POST', '/prompt', { flightIds: [assistant.id], prompt: 'hi' })).status,
    ).toBe(200);
    expect((await tool('set_settings', fontSize)).isError).toBeUndefined();
  });

  /**
   * The Assistant at Full, in a turn the repeat started (so at Limited), and an open board socket
   * whose `send` returns once the daemon has handled what it sent.
   */
  async function repeatTurn() {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then(async (res) => (await res.json()).result as { isError?: boolean; content: unknown });
    const fontSize = { settings: { terminalFontSize: 16 } };
    await call('POST', `/hooks/${assistant.id}`, { hook_event_name: 'SessionStart' }, own);
    expect((await call('POST', '/assistant/level', { level: 'full' })).status).toBe(200);
    expect((await call('POST', '/assistant/repeat', { action: 'today', minutes: 15 })).status).toBe(
      200,
    );
    await vi.waitFor(
      async () => {
        const log = (await (await call('GET', '/assistant/log')).json()) as { text: string }[];
        expect(log.some((l) => l.text.startsWith('Typed'))).toBe(true);
      },
      { timeout: 5000 },
    );
    const atFull = async () => (await tool('set_settings', fontSize)).isError === undefined;
    expect(await atFull()).toBe(false);
    const socket = await openSocket();
    sockets.push(socket.ws);
    // Frames are handled in order: once a subscribe's last answer (`recording`) arrives, those sent
    // before it are done. What earlier ones left queued is read first, so an old answer is never
    // taken for this one.
    const send = async (...msgs: unknown[]) => {
      for (let left = socket.queued().length; left > 0; left--) await socket.next();
      for (const msg of msgs) socket.send(msg);
      socket.send({ type: 'subscribe-flights' });
      while ((await socket.next()).type !== 'recording') {}
    };
    return { assistant, tool, atFull, send };
  }
  const sockets: WebSocket[] = [];
  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.close();
  });

  it("ends the repeat's Limited turn on the user's Enter over the socket, nothing less (#605)", async () => {
    const { assistant, atFull, send } = await repeatTurn();
    const other = registry.create(previous.cwd);
    // Typing without Enter, or Enter in another flight, is not the user turning to it.
    await send(
      { type: 'input', flightId: assistant.id, data: 'abc' },
      { type: 'input', flightId: other.id, data: 'ls\r' },
    );
    expect(await atFull()).toBe(false);
    await send({ type: 'input', flightId: assistant.id, data: '\r' });
    expect(await atFull()).toBe(true);
  });

  it("ends the repeat's Limited turn on the tap that sends what the user dictated (#698)", async () => {
    await call('PUT', '/settings', { assistant: { voice: true } });
    const { assistant, atFull, send } = await repeatTurn();
    const rule = '─'.repeat(60);
    ptys.at(-1)?.print(`\x1b[2J\x1b[H${rule}\r\n❯ \r\n${rule}\x1b[2;3H`);
    const tap = { type: 'input', flightId: assistant.id, data: ' ' };
    await vi.waitFor(() => expect(registry.tail(assistant.id, 5).join('')).toContain('❯'));
    await send(tap);
    expect(await atFull()).toBe(false);
    await send(tap);
    expect(await atFull()).toBe(true);
  });

  it("ends the repeat's Limited turn on a launch's prompt sent by hand (#605)", async () => {
    const { assistant, atFull, send } = await repeatTurn();
    await send({ type: 'send-prompt', flightId: assistant.id });
    expect(await atFull()).toBe(true);
  });

  it('keeps a flight set hands off over the socket from the Assistant (#605)', async () => {
    const { tool, send } = await repeatTurn();
    const other = registry.create(previous.cwd);
    await send({ type: 'set-hands-off', flightId: other.id, handsOff: true });
    expect(registry.info(other.id).handsOff).toBe(true);
    const out = await tool('prompt_flights', { flights: [other.id], text: 'go on', why: 'test' });
    expect(JSON.stringify(out)).toMatch(/the user keeps that flight hands off/);
  });

  it("acts on a mission at Full through the app's own functions, the plan it read only (#601)", async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then(
        async (res) =>
          (await res.json()).result as { isError?: boolean; content: { text: string }[] },
      );
    const id = '7a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
    const plan = {
      summary: 'Two members.',
      members: [
        { name: 'api', task: 'Endpoint.', owns: ['src/api/**'] },
        { name: 'web', task: 'Form.', owns: ['web'] },
      ],
    };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 4,
      plan,
      approved: false,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    // Its Director runs: a mission whose Director has ended is not asked to land (#612).
    registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      role: 'director',
      name: 'Flight Director',
    });
    const digest = async () =>
      JSON.parse((await tool('mission_detail', { mission: id })).content[0]?.text ?? '{}')
        .planDigest as string;
    // At Limited none of Full's own is done.
    for (const [name, args] of [
      ['approve_plan', { mission: id, plan: await digest() }],
      ['land_mission', { mission: id }],
      ['abandon_mission', { mission: id, why: 'w' }],
    ] as const) {
      expect([name, (await tool(name, args)).isError]).toEqual([name, true]);
    }
    expect(missions.get(id)?.approved).toBe(false);
    expect((await call('POST', '/assistant/level', { level: 'full' })).status).toBe(200);
    // The plan it read, by its digest: a plan changed since is not approved.
    const read = await digest();
    await missions.update(id, (r) => ({
      ...r,
      plan: { ...plan, members: [...plan.members, { name: 'docs', task: 'Docs.', owns: [] }] },
    }));
    expect((await tool('approve_plan', { mission: id, plan: read })).isError).toBe(true);
    expect(missions.get(id)?.approved).toBe(false);
    // Changes asked for: no approval until the Director proposes again (#556).
    expect(
      (await tool('change_plan', { mission: id, changes: 'More tests.' })).isError,
    ).toBeFalsy();
    expect(missions.get(id)?.changesAskedAt).toBeTypeOf('number');
    expect((await tool('approve_plan', { mission: id, plan: await digest() })).isError).toBe(true);
    await missions.update(id, ({ changesAskedAt: _a, changes: _c, ...r }) => r);
    expect((await tool('approve_plan', { mission: id, plan: await digest() })).isError).toBeFalsy();
    expect(missions.get(id)?.approved).toBe(true);
    const log = await missions.readLog(id);
    expect(log.some((l) => /^The Assistant .*approved the plan/.test(l.text))).toBe(true);
    expect(log.some((l) => /^The Assistant .*asked for changes/.test(l.text))).toBe(true);
    // Land asks the Director, and the log says who asked.
    expect((await tool('land_mission', { mission: id })).isError).toBeFalsy();
    expect((await missions.readLog(id)).at(-1)?.text).toMatch(
      /Assistant .*asked the Director to land/,
    );
    expect((await tool('abandon_mission', { mission: id, why: 'w' })).isError).toBeFalsy();
    expect(missions.get(id)?.abandonedAt).toBeTypeOf('number');
  });

  it('gives a plan the same digest until a member, task, or file changes (#601)', () => {
    const plan = {
      summary: 'Two.',
      members: [{ name: 'api', task: 'Endpoint.', owns: ['src/api/**'] }],
    };
    const same = planDigest(JSON.parse(JSON.stringify(plan)));
    expect(planDigest(plan)).toBe(same);
    for (const changed of [
      { ...plan, members: [{ ...plan.members[0], name: 'apis' }] },
      { ...plan, members: [{ ...plan.members[0], task: 'Endpoints.' }] },
      { ...plan, members: [{ ...plan.members[0], owns: ['src/**'] }] },
    ]) {
      expect(planDigest(changed as typeof plan)).not.toBe(same);
    }
  });

  it('takes down a card when the call that asked hangs up, so a late Allow does nothing (#554)', async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const api = registry.create(previous.cwd, { name: 'api' });
    registry.stop(api.id);
    await vi.waitFor(() => expect(registry.info(api.id).exit).not.toBeNull());
    // Claude Code stops waiting on its MCP call: the connection goes.
    const hangUp = new AbortController();
    const closing = fetch(`${base}/mcp/${assistant.id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${own}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'close_flight', arguments: { flight: api.id, why: 'It finished.' } },
      }),
      signal: hangUp.signal,
    }).catch(() => 'hung up');
    await vi.waitFor(() => expect(asks.cards()).toHaveLength(1));
    const id = asks.cards()[0]?.id;
    hangUp.abort();
    expect(await closing).toBe('hung up');
    await vi.waitFor(() => expect(asks.cards()).toEqual([]));
    expect((await call('POST', `/assistant/asks/${id}`, { allow: true })).status).not.toBe(200);
    expect(registry.list().map((f) => f.id)).toContain(api.id);
  });

  it('keeps counting its acts through a UserPromptSubmit its own token posts', async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const hook = (hook_event_name: string) =>
      call('POST', `/hooks/${assistant.id}`, { hook_event_name }, own);
    const api = registry.create(previous.cwd, { name: 'api' });
    const rename = (name: string) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'rename_flight', arguments: { flight: api.id, name } },
        },
        own,
      ).then(async (res) => (await res.json()).result as { isError?: boolean });
    // Past the turn's limit, the next act waits on a card: the user says no.
    const overLimit = async (name: string) => {
      const acting = rename(name);
      await vi.waitFor(
        async () => expect(await (await call('GET', '/assistant/asks')).json()).toHaveLength(1),
        { timeout: 5000 },
      );
      const [card] = await (await call('GET', '/assistant/asks')).json();
      expect(card.what).toBe('Go on acting this turn: rename_flight');
      await call('POST', `/assistant/asks/${card.id}`, { allow: false });
      return acting;
    };
    await hook('SessionStart');
    // The user sends it a prompt: a turn the daemon saw start.
    await call('POST', '/prompt', { flightIds: [assistant.id], prompt: 'tidy up' });
    await hook('UserPromptSubmit');
    for (let i = 0; i < TURN_LIMITS.user.calls; i++) {
      expect((await rename(`n${i}`)).isError).toBeFalsy();
    }
    expect((await overLimit('late')).isError).toBe(true);
    // Its own token posts UserPromptSubmit: no new turn, so the limit still holds.
    await hook('UserPromptSubmit');
    expect((await overLimit('later')).isError).toBe(true);
    // And the log says the user started the turn it is still in.
    const log = (await (await call('GET', '/assistant/log')).json()) as { startedBy?: string }[];
    expect(new Set(log.filter((l) => l.startedBy).map((l) => l.startedBy))).toEqual(
      new Set(['user']),
    );
  });

  it('answers a permission card for the user only in Full, and never its own', async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then(
        async (res) =>
          (await res.json()).result as { isError?: boolean; content: { text: string }[] },
      );
    const api = registry.create(previous.cwd, { name: 'api' });
    const asking = (flightId: string, command: string) =>
      call(
        'POST',
        `/hooks/${flightId}`,
        { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } },
        hookTokens.get(flightId) as string,
      ).then((res) => res.json());
    const cardOf = async (flightId: string) => {
      let id = '';
      await vi.waitFor(async () => {
        const cards = (await (await call('GET', '/permissions')).json()) as {
          id: string;
          flightId: string;
        }[];
        id = cards.find((c) => c.flightId === flightId)?.id ?? '';
        expect(id).not.toBe('');
      });
      return id;
    };
    const held = asking(api.id, 'pnpm test');
    const card = await cardOf(api.id);
    // Limited: the card is the user's.
    const refused = await tool('answer_card', { card, decision: 'allow' });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toMatch(/needs Full/);
    // The user turns Full on, in the app.
    // A settings save never turns it on, whatever it says; only the level route does.
    expect((await call('PUT', '/settings', { assistant: { mode: 'full' } })).status).toBe(200);
    expect(await (await call('GET', '/settings')).json()).toEqual({});
    expect((await tool('answer_card', { card, decision: 'allow' })).isError).toBe(true);
    expect((await call('POST', '/assistant/level', { level: 'full' }, own)).status).toBe(401);
    expect((await call('POST', '/assistant/level', { level: 'max' })).status).toBe(400);
    const on = await call('POST', '/assistant/level', { level: 'full' });
    expect(await on.json()).toEqual({ level: 'full', pending: false });
    expect(await (await call('GET', '/settings')).json()).toEqual({ assistant: { mode: 'full' } });
    // A later save of something else keeps it, and cannot drop it either.
    await call('PUT', '/settings', { toastOnDone: true });
    expect(await (await call('GET', '/settings')).json()).toEqual({
      toastOnDone: true,
      assistant: { mode: 'full' },
    });
    const mine = asking(assistant.id, 'dir');
    const ownCard = await cardOf(assistant.id);
    expect((await tool('answer_card', { card: ownCard, decision: 'allow' })).isError).toBe(true);
    // As the app's route: a card of a flight in no mission has no Allow like this (#435).
    expect((await tool('answer_card', { card, decision: 'allow-mission' })).isError).toBe(true);
    // The id answer_card takes is the one list_cards gives.
    const listed = await tool('list_cards', {});
    const fromList = (
      JSON.parse(listed.content[0]?.text ?? '{}') as { cards: { id: string; flight: string }[] }
    ).cards.find((c) => c.flight === api.id);
    expect(fromList?.id).toBe(card);
    expect(
      (await tool('answer_card', { card: fromList?.id ?? '', decision: 'allow' })).isError,
    ).toBeUndefined();
    expect((await held).hookSpecificOutput.decision.behavior).toBe('allow');
    // Its own card still waits on the user, who answers it in the app.
    const cards = (await (await call('GET', '/permissions')).json()) as { id: string }[];
    expect(cards.map((c) => c.id)).toEqual([ownCard]);
    expect((await call('POST', `/permissions/${ownCard}`, { decision: 'deny' })).status).toBe(200);
    await mine;
    // Off again: the next call is refused.
    expect((await call('POST', '/assistant/level', { level: 'limited' })).status).toBe(200);
    expect(await (await call('GET', '/assistant/level')).json()).toEqual({
      level: 'limited',
      pending: false,
    });
    expect((await tool('set_settings', { settings: { terminalFontSize: 16 } })).isError).toBe(true);
    const log = (await (await call('GET', '/assistant/log')).json()) as {
      tool: string;
      outcome?: string;
    }[];
    expect(log.map((l) => [l.tool, l.outcome])).toEqual([
      ['answer_card', 'refused'],
      ['answer_card', 'refused'],
      ['level', undefined],
      ['answer_card', 'refused: the Assistant never answers its own permission cards'],
      // A failure with no line of its own gets one with its reason (#671).
      ['answer_card', "failed: allow-mission is only for a mission flight's card. Use allow."],
      ['answer_card', undefined],
      ['level', undefined],
      ['set_settings', 'refused'],
    ]);
    // Filtered to the decisions in Full and to refusals, and older lines read back (#442).
    const decisions = (await (
      await call('GET', '/assistant/log?tools=answer_card,set_settings&outcome=refused')
    ).json()) as { tool: string }[];
    expect(decisions.map((l) => l.tool)).toEqual([
      'answer_card',
      'answer_card',
      'answer_card',
      'set_settings',
    ]);
    expect((await call('GET', '/assistant/log?before=x')).status).toBe(400);
    expect((await call('GET', '/assistant/log', undefined, own)).status).toBe(401);
  });

  it("keeps a background agent's card past the main agent's turn, for the board and the Assistant (#681)", async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then(async (res) => JSON.parse((await res.json()).result.content[0].text));
    const api = registry.create(previous.cwd, { name: 'api' });
    const token = hookTokens.get(api.id) as string;
    const hook = (body: object) => call('POST', `/hooks/${api.id}`, body, token);
    const agent = { agent_id: 'bg-1', agent_type: 'general-purpose' };
    const command = 'rg -n "Invoke-SAWsl" core | cut -c1-160';
    const cards = async () =>
      (await (await call('GET', '/permissions')).json()) as { id: string; summary: string }[];
    await hook({ hook_event_name: 'SessionStart' });
    await hook({ hook_event_name: 'UserPromptSubmit' });
    // The main agent asks too: its card ends with its turn, as before.
    const mainHeld = hook({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'git push' },
    }).then((r) => r.json());
    const agentHeld = hook({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command },
      ...agent,
    }).then((r) => r.json());
    await vi.waitFor(async () => expect(await cards()).toHaveLength(2));
    // The main agent's turn ends while the background agent still waits on the user.
    const running = [{ id: 't1', type: 'subagent', status: 'running', description: 'Search' }];
    await hook({ hook_event_name: 'Stop', background_tasks: running });
    expect(await mainHeld).toEqual({});
    const [card] = await cards();
    // The card says which agent asked.
    expect(card).toMatchObject({ summary: command, agent: 'general-purpose' });
    expect(registry.info(api.id).status).toBe('needs-you');
    // A turn the agent's report starts does not end it either.
    await hook({ hook_event_name: 'UserPromptSubmit' });
    expect(await cards()).toHaveLength(1);
    // The Assistant sees it, and counts it.
    const listed = (await tool('list_cards', {})) as {
      cards: { id: string; flight: string; agent?: string }[];
    };
    expect(listed.cards.map((c) => [c.id, c.flight, c.agent])).toEqual([
      [card?.id, api.id, 'general-purpose'],
    ]);
    expect(((await tool('app_status', {})) as { cardsWaiting: number }).cardsWaiting).toBe(1);
    // The user allows it in the app: the agent's call goes ahead.
    expect((await call('POST', `/permissions/${card?.id}`, { decision: 'allow' })).status).toBe(
      200,
    );
    expect((await agentHeld).hookSpecificOutput.decision.behavior).toBe('allow');
    expect(registry.info(api.id).status).toBe('working');
    // Another one, ended by its agent stopping: no decision, and the flight goes back to rest.
    const stopped = hook({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
      ...agent,
    }).then((r) => r.json());
    await vi.waitFor(async () => expect(await cards()).toHaveLength(1));
    await hook({ hook_event_name: 'Stop' });
    expect(await cards()).toHaveLength(1);
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'bg-2' });
    expect(await cards()).toHaveLength(1);
    await hook({ hook_event_name: 'SubagentStop', ...agent });
    expect(await stopped).toEqual({});
    expect(await cards()).toEqual([]);
    expect(registry.info(api.id).status).toBe('done');
  });

  it("answers an agent's card only when the user let it, in Full, after listing it (#681)", async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const tool = (name: string, args: object) =>
      call(
        'POST',
        `/mcp/${assistant.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        own,
      ).then(
        async (res) =>
          (await res.json()).result as { isError?: boolean; content: { text: string }[] },
      );
    const api = registry.create(previous.cwd, { name: 'api' });
    const asking = (command: string) =>
      call(
        'POST',
        `/hooks/${api.id}`,
        {
          hook_event_name: 'PermissionRequest',
          tool_name: 'Bash',
          tool_input: { command },
          agent_id: 'bg-1',
          agent_type: 'general-purpose',
        },
        hookTokens.get(api.id) as string,
      ).then((res) => res.json());
    const cardFor = async (summary: string) => {
      let id = '';
      await vi.waitFor(async () => {
        const cards = (await (await call('GET', '/permissions')).json()) as {
          id: string;
          summary: string;
        }[];
        id = cards.find((c) => c.summary === summary)?.id ?? '';
        expect(id).not.toBe('');
      });
      return id;
    };
    const held = asking('rg -n Invoke-SAWsl core');
    const card = await cardFor('rg -n Invoke-SAWsl core');
    const answer = () => tool('answer_card', { card, decision: 'allow' });
    // Limited: no card is its to answer.
    expect((await answer()).content[0]?.text).toMatch(/needs Full/);
    expect((await call('POST', '/assistant/level', { level: 'full' })).status).toBe(200);
    // Full alone is not enough: the switch is off by default.
    const off = await answer();
    expect(off.isError).toBe(true);
    expect(off.content[0]?.text).toMatch(
      /not let the Assistant answer cards from a flight's agents/,
    );
    // It can never turn the switch on itself.
    expect(
      (await tool('set_settings', { settings: { assistant: { agentCards: true } } })).isError,
    ).toBe(true);
    // The user turns it on in Settings.
    expect((await call('PUT', '/settings', { assistant: { agentCards: true } })).status).toBe(200);
    // Still only a card list_cards showed in this turn.
    const unseen = await answer();
    expect(unseen.isError).toBe(true);
    expect(unseen.content[0]?.text).toMatch(/list_cards has not shown that card/);
    await tool('list_cards', {});
    const done = await answer();
    expect(done.isError).toBeUndefined();
    expect(done.content[0]?.text).toBe(
      "Allowed api's general-purpose agent's Bash (rg -n Invoke-SAWsl core).",
    );
    expect((await held).hookSpecificOutput.decision.behavior).toBe('allow');
    // Back to Limited, the switch does nothing.
    const next = asking('ls');
    const nextCard = await cardFor('ls');
    await call('POST', '/assistant/level', { level: 'limited' });
    await tool('list_cards', {});
    expect((await tool('answer_card', { card: nextCard, decision: 'allow' })).isError).toBe(true);
    expect((await call('POST', `/permissions/${nextCard}`, { decision: 'deny' })).status).toBe(200);
    await next;
    // Every try is in the log, the answer naming the agent.
    const log = (await (await call('GET', '/assistant/log')).json()) as {
      tool: string;
      text: string;
      outcome?: string;
    }[];
    const cardLines = log.filter((l) => l.tool === 'answer_card');
    expect(cardLines.map((l) => l.outcome)).toEqual([
      'refused',
      "refused: the user has not let the Assistant answer cards from a flight's agents (Settings, Assistant)",
      'refused: list_cards has not shown that card in this turn: read it, tell the user, and answer only as they say',
      undefined,
      'refused',
    ]);
    expect(cardLines[3]?.text).toBe(
      "Allowed api's general-purpose agent's Bash (rg -n Invoke-SAWsl core), for the user",
    );
  });

  it('go when the flight that asked has ended', async () => {
    const flight = await (await call('POST', '/assistant/start')).json();
    const asked = asks.ask('Remove a worktree', 'It is merged.');
    const [card] = asks.cards();
    ptys.at(-1)?.kill();
    await vi.waitFor(() => expect(registry.info(flight.id).exit).not.toBeNull());
    expect(await asked).toBe('gone');
    expect((await call('POST', `/assistant/asks/${card?.id}`, { allow: true })).status).toBe(404);
  });

  it('reach a window as it connects and as they change', async () => {
    await call('POST', '/assistant/start');
    void asks.ask('Close the flight api', 'It finished.');
    const socket = await openSocket();
    socket.send({ type: 'subscribe-flights' });
    const latest = () =>
      socket
        .queued()
        .filter((m) => m.type === 'assistant-asks')
        .at(-1);
    await vi.waitFor(() =>
      expect(latest()?.asks.map((a) => a.what)).toEqual(['Close the flight api']),
    );
    asks.answer(asks.cards()[0]?.id as string, false);
    await vi.waitFor(() => expect(latest()?.asks).toEqual([]));
    socket.ws.close();
  });
});

describe('start again and resume refusals (#433)', () => {
  it('refuses a running flight, one with no conversation to resume, and the Assistant', async () => {
    const f = registry.create(previous.cwd);
    expect((await call('POST', `/flights/${f.id}/restart`)).status).toBe(409);
    expect((await call('POST', `/flights/${f.id}/resume`)).status).toBe(409);
    registry.stop(f.id);
    await vi.waitFor(() => expect(registry.info(f.id).exit).not.toBeNull());
    // Exited, but it never had a conversation: Resume is refused, Start again is not.
    expect((await call('POST', `/flights/${f.id}/resume`)).status).toBe(409);
    expect((await call('POST', `/flights/${f.id}/restart`)).status).toBe(201);
    const assistant = await (await call('POST', '/assistant/start')).json();
    expect((await call('POST', `/flights/${assistant.id}/restart`)).status).toBe(409);
    expect((await call('POST', '/resumable/nobody/resume')).status).toBe(404);
  });
});

describe('a flight that was moved to another computer (#687)', () => {
  it('starts again only once the request says the user was asked', async () => {
    const f = registry.create(previous.cwd);
    registry.stop(f.id);
    await vi.waitFor(() => expect(registry.info(f.id).exit).not.toBeNull());
    registry.markMoved(f.id, 'api-move.zip');
    for (const query of ['', '?movedHere=0']) {
      const res = await call('POST', `/flights/${f.id}/restart${query}`);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/packed for another computer \(api-move\.zip\)/);
    }
    expect(registry.info(f.id).exit).not.toBeNull();
    expect((await call('POST', `/flights/${f.id}/restart?movedHere=1`)).status).toBe(201);
  });
});

describe('continue and queued prompt routes (#433)', () => {
  it('takes a continue time within two days, cancels it, and empties a queue', async () => {
    const f = registry.create(previous.cwd);
    registry.hook(f.id, { hook_event_name: 'SessionStart', session_id: SESSION });
    registry.hook(f.id, { hook_event_name: 'UserPromptSubmit' });
    const at = Date.now() + 3_600_000;
    const set = await call('POST', `/flights/${f.id}/continue`, { at });
    expect(set.status).toBe(200);
    expect((await set.json()).continueAt).toBe(at);
    for (const bad of [Date.now() - 2 * 60_000, Date.now() + 3 * 24 * 3_600_000]) {
      expect((await call('POST', `/flights/${f.id}/continue`, { at: bad })).status).toBe(400);
    }
    const cancelled = await call('DELETE', `/flights/${f.id}/continue`);
    expect((await cancelled.json()).continueAt).toBeUndefined();
    // A queued follow-up, then Cancel.
    await call('POST', '/prompt', { flightIds: [f.id], prompt: 'later', hold: true });
    expect(registry.info(f.id).queued).toBe(true);
    expect((await call('DELETE', `/flights/${f.id}/queued`)).status).toBe(200);
    expect(registry.info(f.id).queued).toBeUndefined();
    expect((await call('DELETE', '/flights/nobody/queued')).status).toBe(404);
  });
});

describe('sign-in API (#335)', () => {
  it('serves the sign-in as last read', async () => {
    expect(await (await call('GET', '/sign-in')).json()).toEqual(SIGN_IN_UNKNOWN);
  });

  it('opens one sign-in flight in the app folder, running nothing but the sign-in', async () => {
    const first = await call('POST', '/sign-in');
    expect(first.status).toBe(201);
    const flight = FlightInfo.parse(await first.json());
    expect(flight).toMatchObject({ signIn: true, cwd: dataDir, args: [] });
    expect(spawnedArgs).toEqual([[]]);
    // A second click shows the one already running.
    const again = await call('POST', '/sign-in');
    expect(again.status).toBe(200);
    expect(FlightInfo.parse(await again.json()).id).toBe(flight.id);
    expect(spawnedArgs).toHaveLength(1);
    // The app's folder is not one of the user's.
    expect(await (await call('GET', '/recent')).json()).toEqual([]);
  });

  it('does not start an exited sign-in again beside a running one (#384)', async () => {
    const a = FlightInfo.parse(await (await call('POST', '/sign-in')).json());
    registry.stop(a.id);
    await vi.waitFor(() => expect(registry.info(a.id).exit).not.toBeNull());
    const b = FlightInfo.parse(await (await call('POST', '/sign-in')).json());
    expect(b.id).not.toBe(a.id);
    const again = await call('POST', `/flights/${a.id}/restart`);
    expect(again.status).toBe(409);
    expect((await again.json()).error).toMatch(/sign-in is already running/);
    expect(registry.list().filter((f) => f.signIn && !f.exit)).toHaveLength(1);
    // With none running, it starts again as a sign-in.
    registry.stop(b.id);
    await vi.waitFor(() => expect(registry.info(b.id).exit).not.toBeNull());
    expect((await call('POST', `/flights/${a.id}/restart`)).status).toBe(201);
  });

  it('reads the sign-in again when the sign-in flight ends', async () => {
    const flight = FlightInfo.parse(await (await call('POST', '/sign-in')).json());
    const reads = signInReads;
    signInState = {
      known: true,
      loggedIn: true,
      method: 'claude.ai',
      provider: null,
      expiresAt: null,
    };
    registry.stop(flight.id);
    await vi.waitFor(() => expect(signInReads).toBe(reads + 1));
    await vi.waitFor(async () =>
      expect(await (await call('GET', '/sign-in')).json()).toMatchObject({ loggedIn: true }),
    );
  });

  it('reads it again when a turn fails for want of a sign-in', async () => {
    const { id } = FlightInfo.parse(
      await (await call('POST', '/flights', { cwd: dataDir })).json(),
    );
    const reads = signInReads;
    registry.hook(id, { hook_event_name: 'StopFailure', error: 'authentication_failed' });
    await vi.waitFor(() => expect(signInReads).toBe(reads + 1));
    registry.hook(id, { hook_event_name: 'PostToolUse' });
    expect(signInReads).toBe(reads + 1);
  });
});

describe('preflight API', () => {
  it('serves what the daemon did not find when it started', async () => {
    expect(await (await call('GET', '/preflight')).json()).toEqual({ missing: ['gh'] });
    expect((await call('POST', '/preflight', {})).status).toBe(405);
  });
});

describe('diagnostics API', () => {
  it('serves a report with no token, folder, or name of a flight in it', async () => {
    const res = await call('POST', '/flights', { cwd: previous.cwd, name: 'payments-api' });
    expect(res.status).toBe(201);
    const hookToken = hookTokens.get((await res.json()).id) ?? '';
    expect(hookToken).toHaveLength(64);
    errorLog.add(
      `daemon: the hook for payments-api failed in ${previous.cwd}: Bearer ${hookToken} is not ${TOKEN}`,
    );
    const secretFolder = 'D:\\Client Work\\worktrees';
    expect(
      (
        await call('PUT', '/settings', {
          worktreeRoot: secretFolder,
          missionTemplates: [{ name: 'Acme refunds', goal: 'Refund the acme orders.' }],
        })
      ).status,
    ).toBe(200);

    const out = await call('GET', '/diagnostics');
    expect(out.status).toBe(200);
    const { report } = Diagnostics.parse(await out.json());
    expect(report).toContain('App: 1.5.3');
    expect(report).toContain('Programs: claude found, git 2.47.1, curl found, gh not found');
    expect(report).toContain('Flights: 1 (starting 1)');
    expect(report).toContain('daemon: the hook for <flight> failed in <path>');
    // Which features are on, as levels and counts (#523).
    expect(report).toMatch(
      /^Features: Assistant (on|off)[^\n]*, worktree folder chosen, 0 saved launches, 1 own goal template, 0 own quick actions$/m,
    );
    for (const secret of [
      secretFolder,
      'Client Work',
      'Acme refunds',
      TOKEN,
      hookToken,
      previous.cwd,
      os.tmpdir(),
      'Jane Doe',
      'payments-api',
    ]) {
      expect(report).not.toContain(secret);
    }
  });

  it('lists the last errors redacted, newest first, and counts them until seen (#524)', async () => {
    const res = await call('POST', '/flights', { cwd: previous.cwd, name: 'payments-api' });
    const hookToken = hookTokens.get((await res.json()).id) ?? '';
    errorLog.add(`daemon: payments-api failed in ${previous.cwd} with ${hookToken}`);
    errorLog.add('daemon: slow', 'warn');
    const out = DaemonErrors.parse(await (await call('GET', '/diagnostics/errors')).json());
    expect(out.unseen).toBeGreaterThan(0);
    expect(out.errors[0]).toMatchObject({ level: 'warn', text: 'daemon: slow' });
    const text = JSON.stringify(out);
    for (const secret of [previous.cwd, hookToken, 'payments-api']) {
      expect(text).not.toContain(secret);
    }
    const seen = DaemonErrors.parse(
      await (await call('POST', '/diagnostics/errors/seen', {})).json(),
    );
    expect(seen.unseen).toBe(0);
    expect((await call('GET', '/diagnostics/errors', undefined, 'x'.repeat(64))).status).toBe(401);
    expect((await call('POST', '/diagnostics/errors/seen', {}, 'x'.repeat(64))).status).toBe(401);
  });

  it('records at Debug and stops, and the report can cover that time only (#521)', async () => {
    const started = RecordingState.parse(
      await (await call('POST', '/logging/record', { minutes: 5 })).json(),
    );
    expect(started.active?.until).toBeGreaterThan(started.active?.since ?? 0);
    expect(trace.on('debug')).toBe(true);
    expect((await call('POST', '/logging/record', { minutes: 61 })).status).toBe(400);
    const stopped = RecordingState.parse(await (await call('DELETE', '/logging/record')).json());
    expect(stopped.active).toBeNull();
    expect(stopped.last?.since).toBe(started.active?.since);
    expect(trace.on('debug')).toBe(false);
    const out = await call('GET', '/diagnostics?recording=last');
    expect(out.status).toBe(200);
    expect((await call('POST', '/logging/record', {}, 'x'.repeat(64))).status).toBe(401);
    expect((await call('DELETE', '/logging/record', undefined, 'x'.repeat(64))).status).toBe(401);
  });

  it('is read-only and needs the token', async () => {
    expect((await call('POST', '/diagnostics', {})).status).toBe(405);
    expect((await call('GET', '/diagnostics', undefined, 'x'.repeat(64))).status).toBe(401);
  });
});

describe('flights API', () => {
  it('rejects disallowed claude args before spawning', async () => {
    const res = await call('POST', '/flights', {
      cwd: 'C:\\x',
      args: ['--settings', 'C:\\e.json'],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/not allowed/);
  });

  it('answers 400 when claude cannot be started', async () => {
    spawnError = new Error('claude was not found on PATH');
    const res = await call('POST', '/flights', { cwd: previous.cwd });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/not found on PATH/);
  });
});

describe('hooks API', () => {
  it('times each answer, and Copy diagnostics gives the slowest (#522)', async () => {
    const { id } = registry.create(path.join(os.tmpdir(), 'Jane Doe', 'repo'));
    const record = vi.spyOn(hookTimes, 'record');
    try {
      const res = await call('POST', `/hooks/${id}`, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: 'C:\\secret\\plan.md' },
      });
      expect(res.status).toBe(200);
      expect(record).toHaveBeenCalledWith('PreToolUse', expect.any(Number), {
        flightId: id,
        tool: 'Edit',
      });
      // An event the daemon does not know is timed by no name of its own.
      await call('POST', `/hooks/${id}`, { hook_event_name: 'C:\\secret\\plan.md' });
      expect(record).toHaveBeenLastCalledWith('other', expect.any(Number), { flightId: id });
    } finally {
      record.mockRestore();
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      hookTimes.record('PreToolUse', 2600, { flightId: id, tool: 'Edit' });
    } finally {
      warn.mockRestore();
    }
    const { report } = Diagnostics.parse(await (await call('GET', '/diagnostics')).json());
    expect(report).toContain('slowest PreToolUse 2600 ms');
    expect(report).not.toContain('plan.md');
  });

  it('feeds hook events to the flight and answers 200 with an empty object', async () => {
    // Absolute on every platform, with spaces.
    const { id } = registry.create(path.join(os.tmpdir(), 'Jane Doe', 'repo'));
    const res = await call('POST', `/hooks/${id}`, {
      hook_event_name: 'UserPromptSubmit',
      session_id: SESSION,
      prompt: 'hi',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(registry.list()[0]).toMatchObject({ status: 'working', sessionId: SESSION });
  });

  it('answers 200 for an unknown flight, 400 for a bad payload, 401 without the token', async () => {
    expect((await call('POST', '/hooks/nope', { hook_event_name: 'Stop' })).status).toBe(200);
    expect((await call('POST', '/hooks/nope', { nope: 1 })).status).toBe(400);
    const unauthorized = await call(
      'POST',
      '/hooks/nope',
      { hook_event_name: 'Stop' },
      'x'.repeat(64),
    );
    expect(unauthorized.status).toBe(401);
  });

  it("writes a window's errors to daemon.log at any trace level, with the app's token only (#463)", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const flight = registry.create(previous.cwd);
      const errors = [
        {
          proc: 'popout',
          kind: 'render',
          message: `TypeError: x at ws://127.0.0.1:1/ws?token=${'a'.repeat(64)}`,
          stack: '    at Tile (Tile.tsx:1:2)',
        },
      ];
      const hookToken = hookTokens.get(flight.id) as string;
      expect((await call('POST', '/page-errors', { errors }, hookToken)).status).toBe(401);
      expect(logged).not.toHaveBeenCalled();
      expect((await call('POST', '/page-errors', { errors })).status).toBe(200);
      expect(logged).toHaveBeenCalledExactlyOnceWith(
        'daemon: the pop-out window hit render: TypeError: x at ws://127.0.0.1:1/ws?token=<token>\n    at Tile (Tile.tsx:1:2)',
      );
      expect(pageErrorLine({ proc: 'renderer', kind: 'error', message: 'f'.repeat(40) })).toBe(
        'daemon: the board window hit error: <token>',
      );
      // Electron main's are already in daemon.log: they join the error list only (#593).
      logged.mockClear();
      const before = (await (await call('GET', '/diagnostics/errors')).json()).unseen;
      const main = [{ proc: 'main', kind: 'main', message: 'the update check failed: offline' }];
      expect((await call('POST', '/page-errors', { errors: main })).status).toBe(200);
      expect(logged).not.toHaveBeenCalled();
      const after = await (await call('GET', '/diagnostics/errors')).json();
      expect(after.unseen).toBe(before + 1);
      expect(JSON.stringify(after)).toContain('main: the update check failed: offline');
    } finally {
      logged.mockRestore();
    }
  });

  it('tells a failed MCP answer from a good one, for the trace (#465)', () => {
    expect(mcpAnswerIsError({ jsonrpc: '2.0', id: 1, result: { content: [] } })).toBe(false);
    expect(mcpAnswerIsError({ result: { content: [], isError: true } })).toBe(true);
    expect(mcpAnswerIsError({ error: { code: -32601, message: 'x' } })).toBe(true);
    expect(mcpAnswerIsError(null)).toBe(false);
  });

  it('says why an MCP answer failed, leaving out what it quotes (#671)', () => {
    const text = (t: string) => ({
      result: { content: [{ type: 'text', text: t }], isError: true },
    });
    expect(mcpFailureText(text('Not done: it is not waiting on a question now.'))).toBe(
      'Not done: it is not waiting on a question now.',
    );
    expect(mcpFailureText(text('Not done: "Blue" is not one of the options of “Pick”.'))).toBe(
      'Not done: [4 chars] is not one of the options of [4 chars].',
    );
    expect(mcpFailureText({ error: { code: -32601, message: 'Unknown tool' } })).toBe(
      'Unknown tool',
    );
    expect(mcpFailureText({ result: { content: [] } })).toBeNull();
    expect(mcpFailureText(null)).toBeNull();
  });

  it('logs a hook it refuses or cannot use, once per flight and kind (#464)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { id } = registry.create(previous.cwd);
      const wrong = 'x'.repeat(64);
      await call('POST', `/hooks/${id}`, { nope: 1 });
      await call('POST', `/hooks/${id}`, { nope: 2 });
      await call('POST', `/hooks/${id}`, { hook_event_name: 'TurnDone' });
      await call('POST', `/hooks/${id}`, { hook_event_name: 'TurnDone' });
      await call('POST', `/hooks/${id}`, { hook_event_name: 'Stop' }, wrong);
      await call('POST', `/hooks/${id}`, { hook_event_name: 'Stop' }, wrong);
      // A hook the daemon knows, sent rightly, says nothing.
      await call('POST', `/hooks/${id}`, { hook_event_name: 'Stop' });
      // Only this flight: on a slow run a timer of an earlier test can warn about its own.
      const said = warn.mock.calls.map((c) => String(c[0]));
      const lines = said.filter((line) => line.includes(id));
      expect(lines).toHaveLength(3);
      expect(lines[0]).toContain(
        `a hook for flight ${id} could not be read (fields at fault: hook_event_name)`,
      );
      expect(lines[1]).toContain('named an event the daemon does not know ("TurnDone")');
      expect(lines[2]).toContain("was refused: its token is not that flight's");
      expect(lines.join('\n')).not.toContain(wrong);
    } finally {
      warn.mockRestore();
    }
  });

  it('takes large hook posts, and answers 200 even to one over the limit', async () => {
    const { id } = registry.create(previous.cwd);
    const big = { hook_event_name: 'UserPromptSubmit', tool_response: 'x'.repeat(2 * 1024 * 1024) };
    expect((await call('POST', `/hooks/${id}`, big)).status).toBe(200);
    expect(registry.info(id).status).toBe('working');
    // Over the limit, the event is read from the start of the post, so its status change counts.
    const huge = { hook_event_name: 'Stop', tool_response: 'x'.repeat(17 * 1024 * 1024) };
    const res = await call('POST', `/hooks/${id}`, huge);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(registry.info(id).status).toBe('done');
  });

  it('changes nothing for a post over the limit whose event name is not near its start', async () => {
    const { id } = registry.create(previous.cwd);
    await call('POST', `/hooks/${id}`, { hook_event_name: 'UserPromptSubmit' });
    // The words inside a string (a file Claude wrote) are not the event, and the real name comes
    // too late to be read.
    const late = {
      tool_response: `{"hook_event_name":"Stop"}${'x'.repeat(17 * 1024 * 1024)}`,
      hook_event_name: 'Stop',
    };
    expect((await call('POST', `/hooks/${id}`, late)).status).toBe(200);
    expect(registry.info(id).status).toBe('working');
  });

  it('reads the event name from the head of a hook post', () => {
    expect(hookEventInHead('{"session_id":"s","hook_event_name": "PostToolUse","tool_')).toBe(
      'PostToolUse',
    );
    expect(hookEventInHead('{"prompt":"say \\"hook_event_name\\":\\"Stop\\" twice')).toBeNull();
    expect(hookEventInHead('{"hook_event_name":42,"x":"')).toBeNull();
    expect(hookEventInHead('')).toBeNull();
  });

  it('takes a long notification message, cut for display, and still turns the flight red', async () => {
    const { id } = registry.create(previous.cwd);
    const long = {
      hook_event_name: 'Notification',
      notification_type: 'elicitation_dialog',
      message: 'm'.repeat(5000),
      session_id: 'x'.repeat(300),
    };
    expect((await call('POST', `/hooks/${id}`, long)).status).toBe(200);
    expect(registry.info(id)).toMatchObject({ status: 'needs-you', sessionId: null });
    expect(registry.info(id).notice).toHaveLength(4096);
  });

  it("accepts a flight's own hook token only on that flight's hook route", async () => {
    const a = registry.create(previous.cwd);
    const b = registry.create(previous.cwd);
    const own = hookTokens.get(a.id) as string;
    const stop = { hook_event_name: 'Stop' };
    expect((await call('POST', `/hooks/${a.id}`, stop, own)).status).toBe(200);
    expect(registry.info(a.id).status).toBe('done');
    expect((await call('POST', `/hooks/${b.id}`, stop, own)).status).toBe(401);
    expect((await call('POST', '/hooks/nope', stop, own)).status).toBe(401);
    expect((await call('GET', '/flights', undefined, own)).status).toBe(401);
    expect((await call('POST', `/flights/${b.id}/stop`, undefined, own)).status).toBe(401);
    const ws = await upgradeStatus(`${base.replace('http', 'ws')}/ws?token=${own}`);
    expect(ws).toBe(401);
  });

  it('refuses a member edit to a file another member owns, and only that', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const constellation = { id, name: 'Refunds' };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [{ path: 'src/routes/**', member: 'api' }],
      createdAt: 1,
      landedAt: null,
    });
    const wt = (name: string) => ({
      repo: previous.cwd,
      path: path.join(previous.cwd, '..', `refunds-${name}`),
      branch: `constellation/refunds/${name}`,
      base: 'constellation/refunds/landing',
    });
    const web = registry.create(previous.cwd, { constellation, name: 'web', worktree: wt('web') });
    const api = registry.create(previous.cwd, { constellation, name: 'api', worktree: wt('api') });
    const edit = (f: typeof web, file: string, tool = 'Edit') =>
      call(
        'POST',
        `/hooks/${f.id}`,
        {
          hook_event_name: 'PreToolUse',
          tool_name: tool,
          tool_input: { file_path: path.join(wt(f.name ?? '').path, file) },
        },
        hookTokens.get(f.id),
      ).then((r) => r.json());
    expect(await edit(web, path.join('src', 'Routes', 'login.ts'))).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringMatching(/^api owns src\/Routes\/login\.ts/),
      },
    });
    expect(await edit(web, path.join('web', 'Form.tsx'), 'Write')).toEqual({});
    expect(await edit(api, path.join('src', 'routes', 'login.ts'))).toEqual({});
    expect(await missions.readLog(id)).toMatchObject([
      {
        kind: 'refused',
        member: 'web',
        text: 'Refused an edit to src/Routes/login.ts, which api owns.',
      },
    ]);
  });

  it('does not call an edit refused when its answer came after Claude Code went ahead (#548)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const constellation = { id, name: 'Refunds' };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [{ path: 'src/routes/**', member: 'api' }],
      createdAt: 1,
      landedAt: null,
    });
    const worktree = {
      repo: previous.cwd,
      path: path.join(previous.cwd, '..', 'refunds-web'),
      branch: 'constellation/refunds/web',
      base: 'constellation/refunds/landing',
    };
    const web = registry.create(previous.cwd, { constellation, name: 'web', worktree });
    const told: string[] = [];
    const added: string[] = [];
    const services = {
      registry,
      missions,
      inbox: { tell: (_m: string, text: string) => told.push(text) },
      refusals: { add: (_m: string, _who: string, file: string) => added.push(file) },
    } as unknown as Parameters<typeof missionHookAnswer>[0];
    const payload = {
      hook_event_name: 'PreToolUse' as const,
      tool_name: 'Edit',
      tool_input: { file_path: path.join(worktree.path, 'src', 'routes', 'login.ts') },
    };
    // It arrived 5 s ago: Claude Code stopped waiting after 2.
    expect(await missionHookAnswer(services, web.id, payload, performance.now() - 5000)).toEqual(
      {},
    );
    expect(await missions.readLog(id)).toMatchObject([
      {
        kind: 'ownership',
        member: 'web',
        text: 'Could not check an edit to src/routes/login.ts (api owns it) in time: Claude Code went ahead without the check.',
      },
    ]);
    expect(told).toEqual([
      expect.stringMatching(/went ahead unchecked; look at it before merging/),
    ]);
    expect(added).toEqual([]);

    // A check that throws lets the edit go ahead too, and the mission and its Director hear of it
    // the same way (#588).
    told.length = 0;
    const logged: { text: string }[] = [];
    const broken = {
      ...services,
      missions: {
        get: () => ({
          id,
          repo: previous.cwd,
          get owners(): never {
            throw new Error('owners unreadable');
          },
        }),
        log: async (_m: string, entry: { text: string }) => void logged.push(entry),
      },
    } as unknown as Parameters<typeof missionHookAnswer>[0];
    expect(await missionHookAnswer(broken, web.id, payload)).toEqual({});
    expect(logged).toEqual([
      expect.objectContaining({
        text: expect.stringMatching(
          /Could not check an edit to .*owners unreadable.*went ahead unchecked/,
        ),
      }),
    ]);
    expect(told).toEqual([expect.stringMatching(/could not be checked .* went ahead unchecked/)]);
  });

  it('lets an Assistant call go ahead when its guard throws, and logs that (#623)', async () => {
    const logged: { tool: string; outcome?: string }[] = [];
    const services = {
      registry: { find: () => ({ role: 'assistant' }) },
      assistant: {
        get folder(): never {
          throw new Error('no folder');
        },
      },
      assistantLog: { add: async (entry: { tool: string }) => void logged.push(entry) },
    } as unknown as Parameters<typeof assistantHookAnswer>[0];
    const payload = {
      hook_event_name: 'PreToolUse' as const,
      tool_name: 'Bash',
      tool_input: { command: 'dir' },
    };
    expect(await assistantHookAnswer(services, 'a1', payload)).toBeNull();
    expect(logged).toEqual([
      expect.objectContaining({ tool: 'Bash', outcome: 'not checked: no folder' }),
    ]);
  });

  it('raises no card for a mission flight that exits while its edit is checked (#623)', async () => {
    const flight = registry.create(previous.cwd);
    const live = { ...registry.find(flight.id), constellation: { id: 'm', name: 'M' } };
    let looks = 0;
    const ask = vi.fn();
    const services = {
      // Live when the request arrives, exited once the path check is done.
      registry: {
        find: () => (looks++ === 0 ? live : { ...live, exit: { exitCode: 0, signal: null } }),
      },
      missions: { get: () => ({ id: 'm', owners: [] }) },
      permissions: { ask },
      inbox: { tell: vi.fn() },
      settings: { get: async () => ({}) },
    } as unknown as Parameters<typeof answerPermission>[0];
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      destroyed: false,
      writeHead: vi.fn(),
      end: vi.fn(),
    });
    const payload = {
      hook_event_name: 'PermissionRequest' as const,
      tool_name: 'Edit',
      tool_input: { file_path: path.join(previous.cwd, 'a.ts') },
    };
    await answerPermission(services, flight.id, payload, res as unknown as http.ServerResponse);
    expect(looks).toBe(2);
    expect(ask).not.toHaveBeenCalled();
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
    expect(res.end).toHaveBeenCalledWith('{}');
  });

  it('raises no card for a request Claude Code closed while its edit was checked (#612)', async () => {
    const flight = registry.create(previous.cwd);
    const live = { ...registry.find(flight.id), constellation: { id: 'm', name: 'M' } };
    const ask = vi.fn();
    const services = {
      registry: { find: () => live },
      missions: { get: () => ({ id: 'm', owners: [] }) },
      permissions: { ask },
      inbox: { tell: vi.fn() },
      settings: { get: async () => ({}) },
    } as unknown as Parameters<typeof answerPermission>[0];
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      destroyed: false,
      writeHead: vi.fn(),
      end: vi.fn(),
    });
    const payload = {
      hook_event_name: 'PermissionRequest' as const,
      tool_name: 'Edit',
      tool_input: { file_path: path.join(previous.cwd, 'a.ts') },
    };
    const answered = answerPermission(
      services,
      flight.id,
      payload,
      res as unknown as http.ServerResponse,
    );
    // Closed while the paths are read off the event loop.
    res.emit('close');
    await answered;
    expect(ask).not.toHaveBeenCalled();
    expect(res.listenerCount('close')).toBe(0);
  });

  it('answers an Assistant tool that throws as a tool error, with HTTP 200 (#623)', async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    const list = vi.spyOn(registry, 'list').mockImplementation(() => {
      throw new Error('registry unreadable');
    });
    const res = await call(
      'POST',
      `/mcp/${assistant.id}`,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'board_digest', arguments: {} },
      },
      own,
    ).finally(() => list.mockRestore());
    expect(res.status).toBe(200);
    expect((await res.json()).result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/^board_digest failed: registry unreadable/) }],
    });
  });

  it('logs a refused MCP board request once per flight (#618)', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (let i = 0; i < 2; i++) {
        const res = await call('POST', '/mcp/no-such-flight', {}, 'x'.repeat(64));
        expect(res.status).toBe(401);
      }
      expect(warned.mock.calls.map((c) => String(c[0]))).toEqual([
        expect.stringMatching(
          /^daemon: an MCP board request for flight no-such-flight was refused/,
        ),
      ]);
    } finally {
      warned.mockRestore();
    }
  });

  it('answers 400 invalid JSON to a body that is not JSON (#623)', async () => {
    const res = await fetch(`${base}/prompt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'The request is not valid JSON.' });
  });

  it('notes the Director when a member turn leaves a shell write to a file another owns (#195)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const constellation = { id, name: 'Refunds' };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [{ path: 'src/routes/**', member: 'api' }],
      createdAt: 1,
      landedAt: null,
    });
    const worktree = {
      repo: previous.cwd,
      path: path.join(previous.cwd, '..', 'refunds-web'),
      branch: 'constellation/refunds/web',
      base: 'constellation/refunds/landing',
    };
    const director = registry.create(previous.cwd, {
      constellation,
      role: 'director',
      name: 'Flight Director',
    });
    const web = registry.create(previous.cwd, { constellation, name: 'web', worktree });
    const asked: { cwd: string; args: string[] }[] = [];
    memberGit = async (cwd, args) => {
      asked.push({ cwd, args });
      if (args[0] === 'status') return ' M src/routes/login.ts\0?? web/Form.tsx\0';
      return 'src/routes/logout.ts\0';
    };
    const stop = (f: typeof web) =>
      call('POST', `/hooks/${f.id}`, { hook_event_name: 'Stop' }, hookTokens.get(f.id));
    // The Director's own turn is never checked.
    expect(await (await stop(director)).json()).toEqual({});
    expect(await (await stop(web)).json()).toEqual({});
    const entries = async () =>
      (await missions.readLog(id)).filter((e) => e.kind === 'ownership').map((e) => e.text);
    await vi.waitFor(async () =>
      expect(await entries()).toEqual([
        'Changed src/routes/login.ts, which api owns, outside the edit tools.',
        'Changed src/routes/logout.ts, which api owns, outside the edit tools.',
      ]),
    );
    expect(asked).toEqual([
      {
        cwd: worktree.path,
        args: ['status', '--porcelain=v1', '-z', '--untracked-files=normal'],
      },
      {
        cwd: worktree.path,
        args: [
          'diff',
          '--name-only',
          '--no-renames',
          '-z',
          'constellation/refunds/landing...HEAD',
          '--',
        ],
      },
    ]);
    // The Director is typed it once it has taken what it was typed before (the end of the turn).
    await call(
      'POST',
      `/hooks/${director.id}`,
      { hook_event_name: 'UserPromptSubmit' },
      hookTokens.get(director.id),
    );
    await stop(director);
    await vi.waitFor(() =>
      expect(ptys[0]?.writes.join('')).toContain(
        'web changed src/routes/login.ts, which api owns, outside the edit tools.',
      ),
    );
    // The next turn reports nothing again.
    await stop(web);
    await vi.waitFor(() => expect(asked).toHaveLength(4));
    await new Promise((r) => setImmediate(r));
    expect(await entries()).toHaveLength(2);
  });

  it("types a member's note to the Director, and tells the member when its file is opened (#219)", async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const constellation = { id, name: 'Refunds' };
    const members = [
      { name: 'web', task: 'Form.', owns: [] },
      { name: 'api', task: 'Endpoint.', owns: ['src/routes/**'] },
    ];
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: { summary: '', members },
      approved: true,
      owners: [{ path: 'src/routes/**', member: 'api' }],
      createdAt: 1,
      landedAt: null,
    });
    const worktree = {
      repo: previous.cwd,
      path: path.join(previous.cwd, '..', 'refunds-web'),
      branch: 'constellation/refunds/web',
      base: 'constellation/refunds/landing',
    };
    const director = registry.create(previous.cwd, {
      constellation,
      role: 'director',
      name: 'Flight Director',
    });
    const web = registry.create(previous.cwd, { constellation, name: 'web', worktree });
    const hook = (f: typeof web, body: object) =>
      call('POST', `/hooks/${f.id}`, body, hookTokens.get(f.id));
    const tool = async (f: typeof web, name: string, args: object) => {
      const res = await call(
        'POST',
        `/mcp/${f.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        hookTokens.get(f.id),
      );
      return (await res.json()).result.content[0].text as string;
    };
    // Both idle, so what FlightDirector types to each arrives at once.
    await hook(director, { hook_event_name: 'Stop' });
    await hook(web, { hook_event_name: 'Stop' });
    const typed = (i: number) => ptys[i]?.writes.join('') ?? '';
    expect(typed(0)).toContain('[FlightDirector] web finished a turn.');
    ptys[0]?.writes.splice(0);
    await hook(director, { hook_event_name: 'UserPromptSubmit' });
    await hook(director, { hook_event_name: 'Stop' });
    expect(
      JSON.parse(await tool(web, 'post_note', { text: 'Please open login.ts.' })),
    ).toMatchObject({ directorTold: true });
    expect(typed(0)).toContain('[FlightDirector] web left a note: Please open login.ts.');
    // The Director's own note is typed to nobody.
    await tool(director, 'post_note', { text: 'On it.' });
    expect(typed(0)).not.toContain('On it.');
    const refused = await hook(web, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(worktree.path, 'src', 'routes', 'login.ts') },
    });
    expect((await refused.json()).hookSpecificOutput.permissionDecision).toBe('deny');
    await hook(web, { hook_event_name: 'Stop' });
    expect(await tool(director, 'set_owner', { path: 'src/routes/**', member: 'web' })).toBe(
      'src/routes/** now belongs to web. web was refused src/routes/login.ts earlier and has been told that it can retry.',
    );
    expect(typed(1)).toContain(
      'You were refused an edit to src/routes/login.ts; you can make it now',
    );
  });

  it('types a held send_member at the member Stop, then tells the Director (#221)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const constellation = { id, name: 'Refunds' };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: { summary: '', members: [{ name: 'api', task: 'Endpoint.', owns: [] }] },
      approved: true,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const director = registry.create(previous.cwd, {
      constellation,
      role: 'director',
      name: 'Flight Director',
    });
    const api = registry.create(previous.cwd, { constellation, name: 'api' });
    const hook = (f: typeof api, body: object) =>
      call('POST', `/hooks/${f.id}`, body, hookTokens.get(f.id));
    const typed = (i: number) => ptys[i]?.writes.join('') ?? '';
    await hook(director, { hook_event_name: 'Stop' });
    await hook(api, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(api.id).status).toBe('working');
    const res = await call(
      'POST',
      `/mcp/${director.id}`,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'send_member', arguments: { name: 'api', text: 'Use the v2 route.' } },
      },
      hookTokens.get(director.id),
    );
    expect((await res.json()).result.content[0].text).toBe('held until api finishes its turn');
    expect(typed(1)).toBe('');
    await hook(api, { hook_event_name: 'Stop', last_assistant_message: 'Endpoint built.' });
    expect(typed(1)).toContain('Use the v2 route.');
    expect(typed(0)).toContain(
      '[FlightDirector] api finished a turn and was then given the note held for it, so it is working again: Endpoint built.',
    );
  });

  it('abandons a mission for the app only, and never one that landed', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const add = (mid: string, landedAt: number | null) =>
      missions.add({
        id: mid,
        name: mid === id ? 'Refunds' : 'Done',
        goal: 'g',
        repo: previous.cwd,
        base: 'main',
        args: [],
        cap: 6,
        plan: null,
        approved: false,
        owners: [],
        createdAt: 1,
        landedAt,
      });
    await add(id, null);
    const done = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6c';
    await add(done, 5);
    const member = registry.create(previous.cwd, { constellation: { id, name: 'Refunds' } });
    const own = hookTokens.get(member.id) as string;
    expect((await call('POST', `/missions/${id}/abandon`, undefined, own)).status).toBe(401);
    expect((await call('POST', `/missions/${done}/abandon`)).status).toBe(409);
    expect((await call('POST', '/missions/nope/abandon')).status).toBe(404);
    const res = await call('POST', `/missions/${id}/abandon`);
    expect(res.status).toBe(200);
    expect((await res.json()).phase).toBe('abandoned');
    expect(missions.get(id)?.abandonedAt).toEqual(expect.any(Number));
    expect(registry.info(member.id).stopped).toBe(true);
  });

  it('removes an ended mission from history for the app only, and never a running one (#444)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const live = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6c';
    const add = (mid: string, abandonedAt?: number) =>
      missions.add({
        id: mid,
        name: mid === id ? 'Refunds' : 'Live',
        goal: 'g',
        repo: previous.cwd,
        base: 'main',
        args: [],
        cap: 6,
        plan: null,
        approved: false,
        owners: [],
        createdAt: 1,
        landedAt: null,
        ...(abandonedAt ? { abandonedAt } : {}),
      });
    await add(id, 2);
    await add(live);
    await missions.log(id, { kind: 'plan', text: 'Planned.' });
    const director = registry.create(previous.cwd, {
      constellation: { id: live, name: 'Live' },
      role: 'director',
    });
    const own = hookTokens.get(director.id) as string;
    // A flight's own token never removes a mission.
    expect((await call('POST', `/missions/${id}/forget`, undefined, own)).status).toBe(401);
    expect((await call('POST', '/missions/nope/forget')).status).toBe(400);
    expect(
      (await call('POST', '/missions/7c9e6679-7425-40de-944b-e07fc1f90ae7/forget')).status,
    ).toBe(404);
    const running = await call('POST', `/missions/${live}/forget`);
    expect(running.status).toBe(409);
    expect((await running.json()).error).toMatch(/still running/);
    expect(missions.get(live)).toBeDefined();
    // Over, but its cleanup has not finished: forgetting it would leave its worktrees (#561).
    const unclean = await call('POST', `/missions/${id}/forget`);
    expect(unclean.status).toBe(409);
    expect((await unclean.json()).error).toMatch(/cleanup has not finished/);
    await missions.update(id, (r) => ({ ...r, cleanedAt: 3 }));

    const res = await call('POST', `/missions/${id}/forget`);
    expect(res.status).toBe(200);
    expect(ForgetMissionResponse.parse(await res.json())).toEqual({ forgotten: id });
    expect(missions.get(id)).toBeUndefined();
    expect(await missions.readLog(id)).toEqual([]);
    const listed = (await (await call('GET', '/missions')).json()) as { id: string }[];
    expect(listed.map((m) => m.id)).toEqual([live]);
  });

  it('pauses and resumes a mission for the app only, and never one that is over (#510)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const done = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6c';
    const add = (mid: string, landedAt: number | null) =>
      missions.add({
        id: mid,
        name: mid === id ? 'Refunds' : 'Done',
        goal: 'g',
        repo: previous.cwd,
        base: 'main',
        args: [],
        cap: 6,
        plan: null,
        approved: false,
        owners: [],
        createdAt: 1,
        landedAt,
      });
    await add(id, null);
    await add(done, 5);
    const director = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      role: 'director',
    });
    const own = hookTokens.get(director.id) as string;
    // A flight's own token, its Director's included, never pauses or resumes a mission.
    expect((await call('POST', `/missions/${id}/pause`, undefined, own)).status).toBe(401);
    expect((await call('POST', `/missions/${id}/resume`, undefined, own)).status).toBe(401);
    expect(missions.get(id)?.pausedAt).toBeUndefined();
    expect((await call('POST', '/missions/nope/pause')).status).toBe(400);
    expect((await call('POST', `/missions/${done}/pause`)).status).toBe(409);
    const paused = await call('POST', `/missions/${id}/pause`);
    expect(paused.status).toBe(200);
    expect(MissionInfo.parse(await paused.json()).pausedAt).toEqual(expect.any(Number));
    expect(missions.get(id)?.pausedAt).toEqual(expect.any(Number));
    const resumed = await call('POST', `/missions/${id}/resume`);
    expect(resumed.status).toBe(200);
    expect(MissionInfo.parse(await resumed.json()).pausedAt).toBeUndefined();
    expect(missions.get(id)?.pausedAt).toBeUndefined();
  });

  it('approves only the plan the user read, and only with the app token', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const shown = {
      summary: 'One member.',
      members: [{ name: 'api', task: 'Endpoint.', owns: [] }],
    };
    const swapped = { summary: '', members: [{ name: 'api', task: 'Delete it all.', owns: [] }] };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: swapped,
      approved: false,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const member = registry.create(previous.cwd, { constellation: { id, name: 'Refunds' } });
    const own = hookTokens.get(member.id) as string;
    // A flight's own token never approves.
    expect((await call('POST', `/missions/${id}/approve`, { plan: swapped }, own)).status).toBe(
      401,
    );
    // The Director replaced the plan after the user read `shown`: nothing is approved.
    const stale = await call('POST', `/missions/${id}/approve`, { plan: shown });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toMatch(/changed the plan/);
    expect(missions.get(id)?.approved).toBe(false);
    expect((await call('POST', `/missions/${id}/approve`, {})).status).toBe(400);
    expect((await call('POST', `/missions/${id}/approve`, { plan: swapped })).status).toBe(200);
    expect(missions.get(id)?.approved).toBe(true);
  });

  it('neither approves nor changes the plan of a mission that is over (#488)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const plan = { summary: '', members: [{ name: 'api', task: 'Endpoint.', owns: [] }] };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan,
      approved: false,
      owners: [],
      createdAt: 1,
      landedAt: null,
      abandonedAt: 2,
    });
    const approve = await call('POST', `/missions/${id}/approve`, { plan });
    expect([approve.status, (await approve.json()).error]).toEqual([409, 'This mission is over.']);
    expect((await call('POST', `/missions/${id}/change`, { text: 'Fewer.' })).status).toBe(409);
    expect(missions.get(id)?.approved).toBe(false);
    expect(await missions.readLog(id)).toEqual([]);
  });

  it('does not approve a plan the Director proposed while the approval was arriving', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const shown = {
      summary: 'One member.',
      members: [{ name: 'api', task: 'Endpoint.', owns: [] }],
    };
    const swapped = { summary: '', members: [{ name: 'api', task: 'Delete it all.', owns: [] }] };
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: shown,
      approved: false,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    // The approval of `shown` arrives in two parts, and the Director's new plan lands between.
    const looked = vi.spyOn(missions, 'get');
    const text = JSON.stringify({ plan: shown });
    const req = http.request(`${base}/missions/${id}/approve`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(text),
      },
    });
    const answered = new Promise<{ status: number; body: string }>((resolve, reject) => {
      req.on('error', reject);
      req.on('response', (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
    });
    req.write(text.slice(0, 10));
    await vi.waitFor(() => expect(looked).toHaveBeenCalledWith(id));
    looked.mockRestore();
    await missions.update(id, (r) => ({ ...r, plan: swapped, approved: false }));
    req.end(text.slice(10));
    const { status, body } = await answered;
    expect(status).toBe(409);
    expect(JSON.parse(body).error).toMatch(/changed the plan/);
    expect(missions.get(id)).toMatchObject({ plan: swapped, approved: false });
  });

  it('holds a mission flight permission until the user answers its card in the app', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const web = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      name: 'web',
    });
    const own = hookTokens.get(web.id) as string;
    const ask = (command: string) =>
      call(
        'POST',
        `/hooks/${web.id}`,
        { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } },
        own,
      ).then((r) => r.json());
    const held = ask('npm install');
    const card = async () => {
      for (let i = 0; i < 50; i++) {
        const [m] = await (await call('GET', '/missions')).json();
        if (m?.permissions?.length) return m.permissions[0];
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error('no card');
    };
    const c = await card();
    expect(c).toMatchObject({ member: 'web', tool: 'Bash', summary: 'npm install' });
    const answer = (cid: string, body: object, token = TOKEN) =>
      call('POST', `/missions/${id}/permissions/${cid}`, body, token);
    // A flight's own token cannot answer a permission.
    expect((await answer(c.id, { decision: 'allow' }, own)).status).toBe(401);
    expect((await answer(c.id, { decision: 'allow' })).status).toBe(200);
    expect(await held).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
    expect((await answer(c.id, { decision: 'allow' })).status).toBe(404);
    // Answered in the tile instead: the call runs, its PostToolUse clears the card.
    const tile = ask('npm test');
    await card();
    await call(
      'POST',
      `/hooks/${web.id}`,
      { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } },
      own,
    );
    expect(await tile).toEqual({});
    expect((await (await call('GET', '/missions')).json())[0].permissions).toEqual([]);
    expect(await missions.readLog(id)).toMatchObject([
      { kind: 'permission', text: 'Asks to use Bash: npm install' },
      { kind: 'permission', text: 'You allowed: Bash npm install' },
      { kind: 'permission', text: 'Asks to use Bash: npm test' },
    ]);
    // A question to the user is answered in the tile: it is never held or shown as a card.
    const question = await call(
      'POST',
      `/hooks/${web.id}`,
      {
        hook_event_name: 'PermissionRequest',
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Push now?' }] },
      },
      own,
    );
    expect(await question.json()).toEqual({});
    expect((await (await call('GET', '/missions')).json())[0].permissions).toEqual([]);
    expect(await missions.readLog(id)).toHaveLength(3);
  });

  it('reads the log of a mission it knows, past ones too, and of nothing else (#192)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [],
      createdAt: 1,
      landedAt: 2,
    });
    await missions.log(id, { kind: 'landing', text: 'Landed on main.' });
    // A landed mission with no flight left is still listed, and its log still read.
    expect((await (await call('GET', '/missions')).json())[0]).toMatchObject({
      id,
      phase: 'landed',
    });
    const log = await call('GET', `/missions/${id}/log`);
    expect(log.status).toBe(200);
    const lines = await log.json();
    // Cleanup adds its own line after it (here, that git could not be run).
    expect(lines[0]).toMatchObject({ kind: 'landing', text: 'Landed on main.' });
    for (const other of [
      '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      encodeURIComponent('..\\..\\flights'),
      encodeURIComponent('../daemon'),
    ]) {
      expect((await call('GET', `/missions/${other}/log`)).status, other).toBe(404);
    }
  });

  it('takes a call off the waiting ones when its permission is answered in the app (#174)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const web = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      name: 'web',
    });
    const own = hookTokens.get(web.id) as string;
    const ask = (command: string) =>
      call(
        'POST',
        `/hooks/${web.id}`,
        { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } },
        own,
      ).then((r) => r.json());
    const card = async (summary: string) => {
      for (let i = 0; i < 50; i++) {
        const [m] = await (await call('GET', '/missions')).json();
        const found = m?.permissions?.find((p: { summary: string }) => p.summary === summary);
        if (found) return found as { id: string };
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`no card for ${summary}`);
    };
    const answer = async (summary: string, body: object) => {
      const { id: cid } = await card(summary);
      expect((await call('POST', `/missions/${id}/permissions/${cid}`, body)).status).toBe(200);
    };
    const status = () => registry.info(web.id).status;
    await call('POST', `/hooks/${web.id}`, { hook_event_name: 'UserPromptSubmit' }, own);

    // Two calls wait at once. Allowing one leaves the flight red for the other; denying that
    // one, which sends no hook of its own, lets the flight go back to working.
    const first = ask('npm install');
    const second = ask('rm -rf build');
    await card('npm install');
    await card('rm -rf build');
    expect(status()).toBe('needs-you');
    await answer('npm install', { decision: 'allow-mission' });
    expect((await first).hookSpecificOutput.decision.behavior).toBe('allow');
    expect(status()).toBe('needs-you');
    await answer('rm -rf build', { decision: 'deny' });
    expect((await second).hookSpecificOutput.decision.behavior).toBe('deny');
    expect(status()).toBe('working');

    // Allowed by the earlier "Allow like this": no card, and the call does not go on waiting.
    expect((await ask('npm install')).hookSpecificOutput.decision.behavior).toBe('allow');
    expect(status()).toBe('working');
    // The rule is in the mission's record (#194), so it outlasts the daemon; the denied call
    // and the plain Allow left none.
    expect(missions.get(id)?.rules).toEqual([{ tool: 'Bash', words: ['npm', 'install'] }]);

    // No answer in the app (Claude Code stopped waiting, as when the tile's prompt was
    // answered): the call still waits, until its own hooks say otherwise.
    const gone = new AbortController();
    const dropped = fetch(`${base}/hooks/${web.id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${own}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command: 'npm publish' },
      }),
      signal: gone.signal,
    }).catch(() => null);
    await card('npm publish');
    gone.abort();
    await dropped;
    await vi.waitFor(async () =>
      expect((await (await call('GET', '/missions')).json())[0].permissions).toEqual([]),
    );
    expect(status()).toBe('needs-you');
  });

  it("holds every flight to the user's rules: refuses, or asks, and never allows (#519)", async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [],
      createdAt: 1,
      landedAt: null,
      // The user allowed every plain git push of this mission's earlier.
      rules: [{ tool: 'Bash', words: ['git', 'push'] }],
    });
    const plain = registry.create(previous.cwd, { name: 'api' });
    const member = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      name: 'web',
    });
    const assistant = registry.create(previous.cwd, { role: 'assistant' });
    const hook = async (flight: string, event: string, tool: string, input: object) =>
      (
        await call(
          'POST',
          `/hooks/${flight}`,
          { hook_event_name: event, tool_name: tool, tool_input: input },
          hookTokens.get(flight),
        )
      ).json();
    const before = (flight: string, command: string) =>
      hook(flight, 'PreToolUse', 'Bash', { command });

    // No rules: every call is answered as it always was.
    expect(await before(plain.id, 'rm -rf /')).toEqual({});

    const rules = [
      { tool: 'Bash', match: 'rm -rf /', action: 'deny', reason: 'It deletes the disk' },
      { tool: 'Bash', match: 'git push', action: 'ask' },
      { tool: 'any', match: '.env', action: 'deny' },
    ];
    expect((await call('PUT', '/settings', { rules })).status).toBe(200);
    for (const flight of [plain.id, member.id, assistant.id]) {
      expect(await before(flight, 'rm -rf /')).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: expect.stringContaining('It deletes the disk. Do not try'),
        },
      });
      expect(await before(flight, 'git push origin main')).toMatchObject({
        hookSpecificOutput: { permissionDecision: 'ask' },
      });
      expect(await hook(flight, 'PreToolUse', 'Read', { file_path: '.env' })).toMatchObject({
        hookSpecificOutput: { permissionDecision: 'deny' },
      });
      // Each part of a chain, and one that cannot be read (#519).
      expect(await before(flight, 'cd a && rm -rf /')).toMatchObject({
        hookSpecificOutput: { permissionDecision: 'deny' },
      });
      expect(await before(flight, 'git add . && git push')).toMatchObject({
        hookSpecificOutput: {
          permissionDecision: 'ask',
          permissionDecisionReason: 'Your rule asks before this (git push).',
        },
      });
      expect(await before(flight, 'cat run.txt | bash')).toMatchObject({
        hookSpecificOutput: {
          permissionDecision: 'ask',
          permissionDecisionReason: expect.stringContaining('could not tell for sure'),
        },
      });
      // Nothing matched: no decision, and never an allow.
      expect(await before(flight, 'git status')).toEqual({});
      expect(await hook(flight, 'PostToolUse', 'Bash', { command: 'rm -rf /' })).toEqual({});
    }
    expect((await missions.readLog(id)).map((l) => l.text)).toEqual([
      'Bash rm -rf /: refused by your rule (rm -rf /).',
      'Bash git push origin main: sent to you by your rule (git push).',
      'Read .env: refused by your rule (.env).',
      'Bash cd a && rm -rf /: refused by your rule (rm -rf /).',
      'Bash git add . && git push: sent to you by your rule (git push).',
      'Bash cat run.txt | bash: sent to you as it may match your rule (rm -rf /).',
    ]);

    // The card: raised though the mission allows git push, with no Allow like this, and not one
    // the Assistant may answer. Allowing it answers this call only.
    const asked = hook(member.id, 'PermissionRequest', 'Bash', { command: 'git push' });
    const card = await vi.waitFor(async () => {
      const [m] = await (await call('GET', '/missions')).json();
      expect(m.permissions).toHaveLength(1);
      return m.permissions[0];
    });
    expect(card.rule).toContain('Your rule asks before this (git push)');
    expect(card).not.toHaveProperty('like');
    await call('POST', `/missions/${id}/permissions/${card.id}`, { decision: 'allow-mission' });
    expect((await asked).hookSpecificOutput.decision.behavior).toBe('allow');
    expect(missions.get(id)?.rules).toHaveLength(1);
    // A refused call that reaches the prompt (its first hook was too late) is refused there.
    expect(
      await hook(plain.id, 'PermissionRequest', 'Bash', { command: 'rm -rf /' }),
    ).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } });

    // Gone with its rule, at once.
    expect((await call('PUT', '/settings', {})).status).toBe(200);
    expect(await before(plain.id, 'rm -rf /')).toEqual({});
  });

  it('refuses to keep a rule that could match nothing, and keeps the ones it had (#519)', async () => {
    const good = { rules: [{ tool: 'Bash', match: 'git push', action: 'ask' }] };
    expect((await call('PUT', '/settings', good)).status).toBe(200);
    for (const match of ['git push | cat', 'X=1 git push', 'git add . && git push', 'git $X']) {
      const res = await call('PUT', '/settings', {
        rules: [{ tool: 'Bash', match, action: 'deny' }],
      });
      expect([match, res.status]).toEqual([match, expect.any(Number)]);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect((await res.json()).error).toContain('No rule can match');
    }
    expect(await (await call('GET', '/settings')).json()).toEqual(good);
  });

  it('raises no card for a permission asked by a flight that has exited (#186)', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const web = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      name: 'web',
    });
    const own = hookTokens.get(web.id) as string;
    // Only one at rest with a conversation sleeps, and it says why another does not (#641).
    const refused = await call('POST', `/flights/${web.id}/sleep`);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(await refused.json())).toContain('cannot sleep now');
    expect((await call('POST', `/flights/${web.id}/stop`)).status).toBe(200);
    await vi.waitFor(() => expect(registry.info(web.id).exit).not.toBeNull());
    // A hook that was on its way when the flight ended: no decision at once, nothing held.
    const late = await call(
      'POST',
      `/hooks/${web.id}`,
      { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } },
      own,
    );
    expect(await late.json()).toEqual({});
    expect((await (await call('GET', '/missions')).json())[0].permissions).toEqual([]);
    const log = await missions.readLog(id);
    expect(log.filter((entry) => entry.kind === 'permission')).toEqual([]);
  });

  describe('a flight in no mission (#193)', () => {
    type Card = { id: string; flightId: string; member: string; summary: string; like?: string };
    const cards = async (): Promise<Card[]> => (await call('GET', '/permissions')).json();
    const cardFor = async (summary: string) => {
      let found: Card | undefined;
      await vi.waitFor(async () => {
        found = (await cards()).find((c) => c.summary === summary);
        expect(found, `no card for ${summary}`).toBeDefined();
      });
      return found as Card;
    };
    const plain = () => {
      const flight = registry.create(previous.cwd, { name: 'billing' });
      const own = hookTokens.get(flight.id) as string;
      const hook = (body: object) => call('POST', `/hooks/${flight.id}`, body, own);
      const ask = (command: string) =>
        hook({
          hook_event_name: 'PermissionRequest',
          tool_name: 'Bash',
          tool_input: { command },
        }).then((r) => r.json());
      return { flight, own, hook, ask };
    };

    it('holds its permission on a card, answered only by the app', async () => {
      const { flight, own, ask } = plain();
      const socket = await openSocket();
      socket.send({ type: 'subscribe-flights' });
      const pushed = async () => {
        let msg = await socket.next();
        while (msg.type !== 'permissions') msg = await socket.next();
        return msg.permissions;
      };
      // Sent on subscribing even when there are none.
      expect(await pushed()).toEqual([]);

      const held = ask('npm install');
      const card = await cardFor('npm install');
      expect(card).toMatchObject({ flightId: flight.id, member: 'billing' });
      // No suggestion of Claude Code's came with it (a project's hook asked): no Allow like this.
      expect(card.like).toBeUndefined();
      expect(await pushed()).toEqual([card]);
      expect(registry.info(flight.id).status).toBe('needs-you');
      // No mission lists it.
      expect(await (await call('GET', '/missions')).json()).toEqual([]);

      const answer = (body: object, token = TOKEN) =>
        call('POST', `/permissions/${card.id}`, body, token);
      // Not its own token, not another flight's, not a mission's route, and no rule.
      const other = registry.create(previous.cwd);
      expect((await answer({ decision: 'allow' }, own)).status).toBe(401);
      expect((await answer({ decision: 'allow' }, hookTokens.get(other.id) as string)).status).toBe(
        401,
      );
      const viaMission = `/missions/5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b/permissions/${card.id}`;
      expect((await call('POST', viaMission, { decision: 'allow' })).status).toBe(404);
      expect((await answer({ decision: 'allow-mission' })).status).toBe(400);
      expect((await answer({ decision: 'maybe' })).status).toBe(400);
      expect(await cards()).toEqual([card]);
      // It has no board either: no MCP tool is served to it at all.
      const tool = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
      expect((await call('POST', `/mcp/${flight.id}`, tool, own)).status).toBe(404);

      expect((await answer({ decision: 'allow' })).status).toBe(200);
      expect(await held).toEqual({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      });
      expect(await pushed()).toEqual([]);
      expect((await answer({ decision: 'allow' })).status).toBe(404);
      expect((await call('PUT', '/permissions', [])).status).toBe(405);

      // Denied with a reason, which the flight is told.
      const denied = ask('rm -rf build');
      const second = await cardFor('rm -rf build');
      const no = { decision: 'deny', reason: 'Not the build folder.' };
      expect((await call('POST', `/permissions/${second.id}`, no)).status).toBe(200);
      expect((await denied).hookSpecificOutput.decision).toEqual({
        behavior: 'deny',
        message: 'Not the build folder.',
      });
      // The same call again asks again: nothing was remembered.
      const again = ask('npm install');
      const third = await cardFor('npm install');
      expect(third.id).not.toBe(card.id);
      await call('POST', `/permissions/${third.id}`, { decision: 'deny' });
      await again;
      socket.ws.close();
    });

    it('remembers an Allow like this for that flight only, until it is taken back or ends (#609)', async () => {
      const { flight, own, hook } = plain();
      const request = (command: string, over: object = {}) => ({
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command },
        permission_suggestions: [{ type: 'addRules' }],
        cwd: previous.cwd,
        ...over,
      });
      const ask = (command: string, over?: object) =>
        hook(request(command, over)).then((r) => r.json());
      const allowed = {
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      };
      const answer = (id: string, decision: string, token = TOKEN) =>
        call('POST', `/permissions/${id}`, { decision }, token);
      /** Asks, and is answered by the user: what a call that is not covered does. */
      const asks = async (command: string, over?: object) => {
        const held = ask(command, over);
        const card = await cardFor(command);
        expect((await answer(card.id, 'deny')).status).toBe(200);
        await held;
        return card;
      };
      const remembered = () => registry.info(flight.id).remembered;

      const held = ask('npm install a');
      const card = await cardFor('npm install a');
      expect(card.like).toContain('every npm install command');
      // Not with the flight's own token, nor as a mission's answer.
      expect((await answer(card.id, 'allow-flight', own)).status).toBe(401);
      expect((await answer(card.id, 'allow-mission')).status).toBe(400);
      expect(remembered()).toBeUndefined();
      expect((await answer(card.id, 'allow-flight')).status).toBe(200);
      expect(await held).toEqual(allowed);
      expect(remembered()).toEqual([{ id: expect.any(String), covers: card.like }]);

      // The next one like it is allowed at once; the rest ask.
      expect(await ask('npm install b')).toEqual(allowed);
      expect(await cards()).toEqual([]);
      await asks('npm publish');
      expect((await asks('npm install b && npm publish')).like).toBeUndefined();
      expect((await asks('npm install c', { permission_suggestions: undefined })).like).toBe(
        undefined,
      );
      expect((await asks('npm install d', { agent_id: 'a1' })).like).toBeUndefined();
      // Another flight asks.
      const other = registry.create(previous.cwd);
      const theirs = call(
        'POST',
        `/hooks/${other.id}`,
        request('npm install e'),
        hookTokens.get(other.id) as string,
      );
      await answer((await cardFor('npm install e')).id, 'deny');
      await theirs;

      // The user's own ask rule wins over it, and a card that offers none refuses it.
      const rules = [{ tool: 'Bash', match: 'npm install', action: 'ask' }];
      expect((await call('PUT', '/settings', { rules })).status).toBe(200);
      const ruled = ask('npm install f');
      const asked = await cardFor('npm install f');
      expect(asked.like).toBeUndefined();
      expect((await answer(asked.id, 'allow-flight')).status).toBe(400);
      expect((await answer(asked.id, 'deny')).status).toBe(200);
      await ruled;
      expect((await call('PUT', '/settings', {})).status).toBe(200);
      expect(await ask('npm install g')).toEqual(allowed);

      // Taken back: only with the app's token, and from the next call.
      const list = `/flights/${flight.id}/remembered`;
      expect((await call('DELETE', list, undefined, own)).status).toBe(401);
      expect((await call('DELETE', `${list}/nope`)).status).toBe(200);
      expect(remembered()).toHaveLength(1);
      expect((await call('DELETE', `${list}/${remembered()?.[0]?.id}`)).status).toBe(200);
      expect(remembered()).toBeUndefined();
      await asks('npm install h');

      // Gone when the flight ends, and nothing adds one after.
      registry.remember(flight.id, { tool: 'WebFetch' });
      expect(remembered()).toHaveLength(1);
      registry.stop(flight.id);
      await vi.waitFor(() => expect(registry.info(flight.id).exit).not.toBeNull());
      expect(remembered()).toBeUndefined();
      registry.remember(flight.id, { tool: 'WebFetch' });
      expect(remembered()).toBeUndefined();
      expect(registry.rememberedRules(flight.id)).toEqual([]);
    });

    it('drops the card when the tile answers first, the turn ends, or the hook goes away', async () => {
      const { flight, own, hook, ask } = plain();
      // Answered in the tile: the call runs, and its PostToolUse takes the card.
      const tile = ask('npm test');
      await cardFor('npm test');
      await hook({
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'npm test' },
      });
      expect(await tile).toEqual({});
      expect(await cards()).toEqual([]);
      // Denied in the tile sends no hook for the call: the end of the turn takes the card.
      const stopped = ask('npm publish');
      await cardFor('npm publish');
      await hook({ hook_event_name: 'Stop' });
      expect(await stopped).toEqual({});
      expect(await cards()).toEqual([]);
      // Claude Code stopped waiting on the hook.
      const gone = new AbortController();
      const dropped = fetch(`${base}/hooks/${flight.id}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${own}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hook_event_name: 'PermissionRequest',
          tool_name: 'Bash',
          tool_input: { command: 'git push' },
        }),
        signal: gone.signal,
      }).catch(() => null);
      await cardFor('git push');
      gone.abort();
      await dropped;
      await vi.waitFor(async () => expect(await cards()).toEqual([]));
    });

    it('takes the card with the flight when it exits, and raises none after', async () => {
      const { flight, ask } = plain();
      const held = ask('npm install');
      await cardFor('npm install');
      expect((await call('POST', `/flights/${flight.id}/stop`)).status).toBe(200);
      expect(await held).toEqual({});
      await vi.waitFor(() => expect(registry.info(flight.id).exit).not.toBeNull());
      expect(await cards()).toEqual([]);
      // A hook that was on its way when it ended: no decision at once, no card.
      expect(await ask('npm install')).toEqual({});
      expect(await cards()).toEqual([]);
    });

    it('never makes a card of a question to the user', async () => {
      const { hook } = plain();
      const question = await hook({
        hook_event_name: 'PermissionRequest',
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Push now?' }] },
      });
      expect(await question.json()).toEqual({});
      expect(await cards()).toEqual([]);
    });

    it('holds a question menu on a question card, never a permission card (#637)', async () => {
      const { flight, own, hook } = plain();
      const questions = [
        {
          question: 'Which database?',
          header: 'Database',
          options: [{ label: 'Postgres' }, { label: 'SQLite', description: 'One file' }],
          multiSelect: false,
        },
        {
          question: 'Which checks?',
          options: [{ label: 'lint' }, { label: 'test' }],
          multiSelect: true,
        },
      ];
      const held = hook({
        hook_event_name: 'PermissionRequest',
        tool_name: 'AskUserQuestion',
        tool_input: { questions },
      }).then((r) => r.json());
      let listed: { id: string; flightId: string }[] = [];
      for (let i = 0; i < 50 && listed.length === 0; i++) {
        listed = await (await call('GET', '/questions')).json();
        if (listed.length === 0) await new Promise((r) => setTimeout(r, 10));
      }
      expect(listed).toHaveLength(1);
      const card = listed[0] as { id: string; flightId: string };
      expect(card.flightId).toBe(flight.id);
      expect(await cards()).toEqual([]);
      const answer = (body: object, token = TOKEN) =>
        call('POST', `/questions/${card.id}`, body, token);
      // Its own token answers nothing; a label that is not an option, or a missing answer, is refused.
      expect((await answer({ answers: {} }, own)).status).toBe(401);
      expect(
        (
          await answer({
            answers: {
              'Which database?': { labels: ['MySQL'] },
              'Which checks?': { labels: ['lint'] },
            },
          })
        ).status,
      ).toBe(400);
      expect(
        (await answer({ answers: { 'Which database?': { labels: ['SQLite'] } } })).status,
      ).toBe(400);
      const ok = await answer({
        answers: {
          'Which database?': { labels: ['SQLite'] },
          'Which checks?': { labels: ['lint', 'test'] },
        },
      });
      expect(ok.status).toBe(200);
      expect(await held).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: {
            behavior: 'allow',
            updatedInput: {
              questions,
              answers: { 'Which database?': 'SQLite', 'Which checks?': 'lint, test' },
            },
          },
        },
      });
      expect(await (await call('GET', '/questions')).json()).toEqual([]);
      expect((await answer({ answers: {} })).status).toBe(404);
    });

    it('answers a held question with no decision when the turn ends (#637)', async () => {
      const { hook } = plain();
      const held = hook({
        hook_event_name: 'PermissionRequest',
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question: 'Go?', options: [{ label: 'Yes' }] }] },
      }).then((r) => r.json());
      for (let i = 0; i < 50; i++) {
        if ((await (await call('GET', '/questions')).json()).length) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      await hook({ hook_event_name: 'Stop' });
      expect(await held).toEqual({});
      expect(await (await call('GET', '/questions')).json()).toEqual([]);
    });

    it('offers no tool that answers a permission to a constellation member', async () => {
      const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' };
      const member = registry.create(previous.cwd, { constellation, name: 'api' });
      const own = hookTokens.get(member.id) as string;
      // In a constellation with no mission: a card of its own, like any flight in no mission.
      const held = call(
        'POST',
        `/hooks/${member.id}`,
        { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } },
        own,
      ).then((r) => r.json());
      const card = await cardFor('ls');
      const list = await call(
        'POST',
        `/mcp/${member.id}`,
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        own,
      );
      const names: string[] = (await list.json()).result.tools.map((t: { name: string }) => t.name);
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter((n) => /permi|allow|approve|answer/i.test(n))).toEqual([]);
      expect(await cards()).toEqual([card]);
      await call('POST', `/permissions/${card.id}`, { decision: 'allow' });
      expect((await held).hookSpecificOutput.decision.behavior).toBe('allow');
    });
  });

  it("answers a Director tool that throws as that tool's error, not a broken server", async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: false,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const director = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      role: 'director',
      name: 'Flight Director',
    });
    const own = hookTokens.get(director.id) as string;
    // For example, the mission was forgotten between the tool's checks and its save.
    const update = vi
      .spyOn(missions, 'update')
      .mockRejectedValue(new Error(`unknown mission ${id}`));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call(
      'POST',
      `/mcp/${director.id}`,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'propose_plan',
          arguments: { summary: 'One.', members: [{ name: 'api', task: 'Endpoint.', owns: [] }] },
        },
      },
      own,
    );
    update.mockRestore();
    logged.mockRestore();
    expect(res.status).toBe(200);
    const { result } = await res.json();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/propose_plan failed: unknown mission/);
  });

  it('serves the Assistant its own tools, and only the Assistant', async () => {
    const assistant = registry.create(previous.cwd, { role: 'assistant', name: 'Assistant' });
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' };
    const member = registry.create(previous.cwd, { constellation, task: 'Add refunds.' });
    const own = hookTokens.get(assistant.id) as string;
    const theirs = hookTokens.get(member.id) as string;
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    const status = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'app_status' } };
    const names = async (res: Response) =>
      ((await res.json()).result.tools as { name: string }[]).map((t) => t.name);

    const mine = await call('POST', `/mcp/${assistant.id}`, list, own);
    expect(mine.status).toBe(200);
    expect(await names(mine)).toEqual([...ASSISTANT_TOOLS, ...ACT_TOOLS].map((t) => t.name));
    const init = { jsonrpc: '2.0', id: 3, method: 'initialize', params: {} };
    const hello = await (await call('POST', `/mcp/${assistant.id}`, init, own)).json();
    expect(hello.result.instructions).toMatch(/Assistant of FlightDirector/);
    const answer = await (await call('POST', `/mcp/${assistant.id}`, status, own)).json();
    const seen = JSON.parse(answer.result.content[0].text);
    expect(seen.flights.map((f: { id: string }) => f.id)).toEqual([member.id]);
    // A board tool is not one of the Assistant's.
    const board = { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'post_note' } };
    const refused = await (await call('POST', `/mcp/${assistant.id}`, board, own)).json();
    expect(refused.result.isError).toBe(true);

    // The daemon's API token and another flight's token open nothing of the Assistant's.
    expect((await call('POST', `/mcp/${assistant.id}`, list)).status).toBe(401);
    expect((await call('POST', `/mcp/${assistant.id}`, list, theirs)).status).toBe(401);
    // A member gets the plain board: no Assistant tool listed, and none answered.
    expect(await names(await call('POST', `/mcp/${member.id}`, list, theirs))).toEqual(
      BOARD_TOOLS.map((t) => t.name),
    );
    const tried = await (await call('POST', `/mcp/${member.id}`, status, theirs)).json();
    expect(tried.result).toMatchObject({ isError: true });
    expect(tried.result.content[0].text).toBe('Unknown tool: app_status');

    // Once it has ended, nothing speaks for it.
    ptys[0]?.kill();
    await vi.waitFor(() => expect(registry.info(assistant.id).exit).not.toBeNull());
    expect((await call('POST', `/mcp/${assistant.id}`, list, own)).status).toBe(409);
  });

  it('serves the constellation board only to a member, with its own hook token', async () => {
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' };
    const member = registry.create(previous.cwd, { constellation, task: 'Add refunds.' });
    const loose = registry.create(previous.cwd);
    const own = hookTokens.get(member.id) as string;
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_flights' } };
    const res = await call('POST', `/mcp/${member.id}`, list, own);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(JSON.parse(body.result.content[0].text).constellation).toBe('Refunds');
    // The daemon's API token, another flight's token, and a non-member are all refused.
    expect((await call('POST', `/mcp/${member.id}`, list)).status).toBe(401);
    const theirs = hookTokens.get(loose.id) as string;
    expect((await call('POST', `/mcp/${member.id}`, list, theirs)).status).toBe(401);
    expect((await call('POST', `/mcp/${loose.id}`, list, theirs)).status).toBe(404);
    // A notification gets 202 with no body, a GET (no event stream) 405, bad JSON a parse error.
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    expect((await call('POST', `/mcp/${member.id}`, note, own)).status).toBe(202);
    expect((await call('GET', `/mcp/${member.id}`, undefined, own)).status).toBe(405);
    const bad = await fetch(`${base}/mcp/${member.id}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${own}` },
      body: '{nope',
    });
    expect(bad.status).toBe(400);
  });

  it('stops serving the board to a flight that has ended', async () => {
    // Its token is in the environment of everything the flight ran, and a program can outlive
    // it. Stop means stop: an ended Director must not go on running its crew.
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' };
    const member = registry.create(previous.cwd, { constellation, name: 'api' });
    const own = hookTokens.get(member.id) as string;
    const post = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'post_note', arguments: { text: 'still here' } },
    };
    expect((await call('POST', `/mcp/${member.id}`, post, own)).status).toBe(200);
    expect((await call('POST', `/flights/${member.id}/stop`)).status).toBe(200);
    await vi.waitFor(() => expect(registry.info(member.id).exit).not.toBeNull());
    const res = await call('POST', `/mcp/${member.id}`, post, own);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'This flight has ended.' });
  });
});

describe('resume API', () => {
  it('lists previous flights and resumes one with --resume added by the daemon', async () => {
    expect(await (await call('GET', '/resumable')).json()).toEqual([previous]);
    const res = await call('POST', '/resumable/old-1/resume');
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      cwd: previous.cwd,
      args: ['--model', 'opus'],
      sessionId: SESSION,
      muted: true,
      name: 'old api',
      color: '#abcdef',
      worktree: previous.worktree,
    });
    expect(spawnedArgs).toEqual([['--resume', SESSION, '--model', 'opus']]);
    expect(await (await call('GET', '/resumable')).json()).toEqual([]);
    expect((await call('POST', '/resumable/old-1/resume')).status).toBe(404);
  });

  it('says a folder is gone instead of offering a resume that cannot start', async () => {
    isDir = false;
    const res = await call('POST', '/resumable/old-1/resume');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: `this flight's folder is gone: ${previous.cwd}` });
    // The record stays, to be dismissed, and is marked so the banner offers no Resume for it.
    expect(await (await call('GET', '/resumable')).json()).toEqual([
      { ...previous, folderGone: true },
    ]);
    isDir = true;
    expect(await (await call('GET', '/resumable')).json()).toEqual([previous]);
  });

  it('does not resume a flight into a worktree another flight is running in now (#371)', async () => {
    registry.create(previous.cwd, { name: 'new api' });
    const res = await call('POST', '/resumable/old-1/resume');
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/new api is running in this flight's worktree/);
    expect(spawnedArgs.some((a) => a.includes('--resume'))).toBe(false);
  });

  it('keeps the record when the flight fails to start, so resume can be retried', async () => {
    spawnError = new Error('claude was not found on PATH');
    expect((await call('POST', '/resumable/old-1/resume')).status).toBe(400);
    expect(await (await call('GET', '/resumable')).json()).toEqual([previous]);
    spawnError = null;
    expect((await call('POST', '/resumable/old-1/resume')).status).toBe(201);
    expect(await (await call('GET', '/resumable')).json()).toEqual([]);
  });

  it('resumes an offer once when two requests wait on a slow folder together (#186)', async () => {
    const folder = slowFolder();
    const both = [call('POST', '/resumable/old-1/resume'), call('POST', '/resumable/old-1/resume')];
    await vi.waitFor(() => expect(folder.asked()).toBe(2));
    folder.answer();
    const answers = await Promise.all(both);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 404]);
    expect(spawnedArgs).toEqual([['--resume', SESSION, '--model', 'opus']]);
    expect(registry.list()).toHaveLength(1);
  });

  it('dismisses one or all', async () => {
    expect(await (await call('DELETE', '/resumable/old-1')).json()).toEqual([]);
    expect((await call('DELETE', '/resumable')).status).toBe(200);
  });
});

describe('git API', () => {
  it('returns the summary for a flight and 404 for an unknown flight', async () => {
    const { id, cwd } = registry.create(previous.cwd);
    const res = await call('GET', `/flights/${id}/git`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ root: cwd, status: { branch: 'main' }, commits: [] });
    expect((await call('GET', '/flights/nope/git')).status).toBe(404);
  });

  it('validates diff requests and refuses paths outside the repo', async () => {
    const { id } = registry.create(previous.cwd);
    const ok = await call('POST', `/flights/${id}/git/diff`, { kind: 'staged', path: 'a.txt' });
    expect(await ok.json()).toEqual({ original: { text: 'old' }, modified: { text: 'old' } });
    const outside = await call('POST', `/flights/${id}/git/diff`, {
      kind: 'unstaged',
      path: '../x',
    });
    expect(outside.status).toBe(400);
    const badKind = await call('POST', `/flights/${id}/git/diff`, { kind: 'nope', path: 'a' });
    expect(badKind.status).toBe(400);
    expect((await call('GET', `/flights/${id}/git/commits/zz;rm/files`)).status).toBe(400);
  });
});

describe('clone API (#342)', () => {
  const body = () => ({
    url: 'https://github.com/me/app.git',
    parent: path.join(dataDir, 'code'),
    folder: 'app',
  });

  it('starts a clone and answers 202 with its status', async () => {
    const res = await call('POST', '/clone', body());
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ id: 'clone-1', state: 'cloning', error: null });
    expect(cloneStarts).toEqual([body()]);
    const bad = await call('POST', '/clone', { ...body(), url: 'ext::sh -c x' });
    expect(bad.status).toBe(400);
    expect(cloneStarts).toHaveLength(1);
  });

  it('answers a running clone, and 404 for one it does not know', async () => {
    const got = await call('GET', '/clone/clone-1');
    expect(got.status).toBe(200);
    expect((await got.json()).state).toBe('cloning');
    expect((await call('GET', '/clone/nope')).status).toBe(404);
    expect((await call('DELETE', '/clone/nope')).status).toBe(404);
  });

  it('cancels a running clone and answers its cancelled status', async () => {
    const res = await call('DELETE', '/clone/clone-1');
    expect(res.status).toBe(200);
    expect((await res.json()).state).toBe('cancelled');
    expect(cloneCancels).toEqual(['clone-1']);
  });
});

describe('PR API', () => {
  it('returns the cached pull request for the flight repo', async () => {
    const { id } = registry.create(previous.cwd);
    const res = await call('GET', `/flights/${id}/git/pr`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(PR);
  });
});

describe('issues API', () => {
  it("returns the open issues at a folder's repo root, and none without a folder", async () => {
    const res = await call('GET', `/git/issues?repo=${encodeURIComponent(previous.cwd)}`);
    expect(await res.json()).toEqual({ issues: [{ number: 3, title: 'in repo' }] });
    expect(await (await call('GET', '/git/issues')).json()).toEqual({ issues: [] });
  });
});

describe('settings API', () => {
  it('stores hotkey overrides and rejects bad bindings', async () => {
    expect(await (await call('GET', '/settings')).json()).toEqual({});
    const s = { hotkeys: { switcher: 'Ctrl+Shift+K' } };
    expect((await call('PUT', '/settings', s)).status).toBe(200);
    expect(await (await call('GET', '/settings')).json()).toEqual(s);
    expect((await call('PUT', '/settings', { hotkeys: { quit: 'rm -rf /' } })).status).toBe(400);
  });
});

describe('files API', () => {
  it('lists a flight folder and refuses paths outside it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd files api '));
    await writeFile(path.join(dir, 'hello.txt'), 'hi');
    try {
      const { id } = registry.create(dir);
      const listing = await (await call('GET', `/flights/${id}/files?path=`)).json();
      expect(listing.entries.map((e: { name: string }) => e.name)).toEqual(['hello.txt']);
      const read = await (await call('GET', `/flights/${id}/file?path=hello.txt`)).json();
      expect(read).toEqual({ text: 'hi', hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      // Save: refused while the base hash is stale, accepted with the current one.
      const stale = await call('PUT', `/flights/${id}/file?path=hello.txt`, {
        text: 'edited',
        baseHash: 'f'.repeat(64),
      });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toEqual({ conflict: true });
      const saved = await call('PUT', `/flights/${id}/file?path=hello.txt`, {
        text: 'edited',
        baseHash: read.hash,
      });
      expect(saved.status).toBe(200);
      expect(await (await call('GET', `/flights/${id}/file?path=hello.txt`)).json()).toMatchObject({
        text: 'edited',
      });
      expect((await call('GET', `/flights/${id}/file?path=../x`)).status).toBe(400);
      expect((await call('GET', '/flights/nope/files')).status).toBe(404);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('launches API', () => {
  it('stores saved launches and rejects invalid ones', async () => {
    expect(await (await call('GET', '/launches')).json()).toEqual({ launches: [] });
    const launch = {
      name: 'Morning',
      flights: [
        { name: 'api', repoPath: 'D:\\work\\api', prompt: 'Run the tests', color: '#4e94ce' },
        { name: 'web', repoPath: 'D:\\work\\web', claudeArgs: ['--model', 'opus'] },
      ],
    };
    expect((await call('PUT', '/launches', { launches: [launch] })).status).toBe(200);
    expect(await (await call('GET', '/launches')).json()).toEqual({ launches: [launch] });
    const bad = (flights: unknown[]) =>
      call('PUT', '/launches', { launches: [{ name: 'x', flights }] });
    expect((await bad([{ name: 'a', repoPath: 'relative' }])).status).toBe(400);
    expect(
      (await bad([{ name: 'a', repoPath: 'C:\\a', claudeArgs: ['--settings', 'x.json'] }])).status,
    ).toBe(400);
    expect(
      (
        await bad([
          { name: 'a', repoPath: 'C:\\a' },
          { name: 'A', repoPath: 'C:\\b' },
        ])
      ).status,
    ).toBe(400);
  });
});

describe('worktree removal API', () => {
  it('needs a flight with a worktree that has exited', async () => {
    const plain = registry.create(previous.cwd);
    expect((await call('DELETE', `/flights/${plain.id}/worktree`)).status).toBe(404);
    expect((await call('DELETE', '/flights/nope/worktree')).status).toBe(404);
    const running = registry.create(previous.cwd, {
      worktree: { repo: previous.cwd, path: `${previous.cwd}-tree`, branch: 'flight/x' },
    });
    expect(running.worktree?.branch).toBe('flight/x');
    expect((await call('DELETE', `/flights/${running.id}/worktree`)).status).toBe(409);
  });

  it('refuses a worktree request with an option-like branch before running git', async () => {
    const res = await call('POST', '/flights', {
      cwd: previous.cwd,
      worktree: { branch: '--force' },
    });
    expect(res.status).toBe(400);
  });
});

describe('worktree launch and removal', () => {
  let repo: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    });

  beforeEach(() => {
    repo = path.join(dataDir, 'My Repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'README.md'), 'hi\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
  });

  async function launch(name: string) {
    const res = await call('POST', '/flights', {
      cwd: repo,
      name,
      worktree: { branch: `flight/${name}` },
    });
    expect(res.status).toBe(201);
    return res.json();
  }
  async function stop(id: string) {
    expect((await call('POST', `/flights/${id}/stop`)).status).toBe(200);
    await vi.waitFor(() => expect(registry.info(id).exit).not.toBeNull());
  }

  it('launches a flight in a new worktree beside the repo, or under the chosen root', async () => {
    const api = await launch('api');
    expect(api.worktree).toMatchObject({ repo, branch: 'flight/api' });
    expect(api.cwd).toBe(path.join(dataDir, '.flights', 'My Repo', 'api'));
    expect(git(api.cwd, 'branch', '--show-current').trim()).toBe('flight/api');

    const root = path.join(dataDir, 'trees');
    expect((await call('PUT', '/settings', { worktreeRoot: root })).status).toBe(200);
    const web = await launch('web');
    expect(web.cwd).toBe(path.join(root, 'My Repo', 'web'));
    expect(existsSync(path.join(web.cwd, 'README.md'))).toBe(true);
  });

  it("gives a new worktree its repo's listed files and setup step, and says what it left out (#639)", async () => {
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '.env\n');
    writeFileSync(path.join(repo, '.env'), 'KEY=1\n');
    const saved = await call('PUT', '/repo-defaults', {
      repo,
      defaults: { copyFiles: ['.env', 'README.md'], setup: 'pnpm install' },
    });
    expect(saved.status).toBe(200);
    const start = (more: object) =>
      call('POST', '/flights', {
        cwd: repo,
        name: 'api',
        worktree: { branch: 'flight/api' },
        ...more,
      });
    const flight = await (await start({ prompt: 'Fix the cart.' })).json();
    expect(readFileSync(path.join(flight.cwd, '.env'), 'utf8')).toBe('KEY=1\n');
    expect(flight.notCopied).toEqual([{ path: 'README.md', why: 'git tracks it' }]);
    expect(flight.settingUp).toBe(true);
    registry.hook(flight.id, { hook_event_name: 'SessionStart' });
    const typed = ptys.at(-1)?.writes.join('') ?? '';
    expect(typed).toMatch(/Before anything else, .*: pnpm install\n\nFix the cart\./);

    // The same worktree used again is already set up, and its own files are left alone.
    await stop(flight.id);
    writeFileSync(path.join(flight.cwd, '.env'), 'KEY=mine\n');
    const again = await (await start({})).json();
    expect(again.cwd).toBe(flight.cwd);
    expect(readFileSync(path.join(again.cwd, '.env'), 'utf8')).toBe('KEY=mine\n');
    expect(again).not.toHaveProperty('settingUp');
    expect(again.promptPending).toBe(false);

    // A flight in the repo's own folder gets neither, nor does a repo with no defaults.
    const plain = await (await call('POST', '/flights', { cwd: repo, prompt: 'Look.' })).json();
    expect(plain).not.toHaveProperty('settingUp');
    expect(plain).not.toHaveProperty('notCopied');
  });

  it("starts a repo's flights without the user's MCP servers when its defaults say so (#777)", async () => {
    const start = async (more: object = {}) =>
      (await (await call('POST', '/flights', { cwd: repo, ...more })).json()).args;
    expect(await start()).toEqual([]);
    const defaults = { noMcp: true };
    expect((await call('PUT', '/repo-defaults', { repo, defaults })).status).toBe(200);
    expect(await start({ args: ['--model', 'opus'] })).toEqual([
      '--model',
      'opus',
      '--strict-mcp-config',
    ]);
    expect(await start({ args: ['--strict-mcp-config'] })).toEqual(['--strict-mcp-config']);
    const worktree = { branch: 'flight/no-mcp' };
    expect(await start({ name: 'no-mcp', worktree })).toEqual(['--strict-mcp-config']);
    expect((await call('PUT', '/repo-defaults', { repo, defaults: {} })).status).toBe(200);
    expect(await start()).toEqual([]);
  });

  it('refuses a listed file outside the repo or in .git when defaults are saved (#639)', async () => {
    for (const bad of [
      '../x',
      'C:\\x',
      '/x',
      '.git/config',
      'GIT~1/config',
      '.git./x',
      '*.env',
      '.env:s',
    ]) {
      const res = await call('PUT', '/repo-defaults', { repo, defaults: { copyFiles: [bad] } });
      expect([bad, res.status]).toEqual([bad, 400]);
    }
  });

  it('keeps a worktree with uncommitted changes unless forced, and keeps the branch', async () => {
    const flight = await launch('api');
    await stop(flight.id);
    writeFileSync(path.join(flight.cwd, 'notes.md'), 'draft\n');

    const kept = await call('DELETE', `/flights/${flight.id}/worktree`);
    expect(kept.status).toBe(409);
    expect(await kept.json()).toEqual({ error: 'It has uncommitted changes.', changes: 1 });
    expect(existsSync(flight.cwd)).toBe(true);

    expect((await call('DELETE', `/flights/${flight.id}/worktree?force=1`)).status).toBe(200);
    expect(existsSync(flight.cwd)).toBe(false);
    expect(git(repo, 'branch', '--list', 'flight/api')).toContain('flight/api');
    const listed = await (await call('GET', '/flights')).json();
    expect(listed.find((f: { id: string }) => f.id === flight.id).worktree).toBeNull();
  });

  it('answers no Files request for a flight whose worktree was removed', async () => {
    const flight = await launch('api');
    await stop(flight.id);
    expect((await call('DELETE', `/flights/${flight.id}/worktree`)).status).toBe(200);
    for (const [method, route] of [
      ['GET', 'files?path='],
      ['GET', 'file?path=a.txt'],
      ['GET', 'filenames'],
    ] as const) {
      const res = await call(method, `/flights/${flight.id}/${route}`);
      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe("This flight's worktree was removed.");
    }
    const saved = await call('PUT', `/flights/${flight.id}/file?path=a.txt`, {
      text: 'x',
      baseHash: 'f'.repeat(64),
    });
    expect(saved.status).toBe(404);
  });

  it('will not resume or start again a flight whose worktree was removed', async () => {
    const flight = await launch('api');
    registry.hook(flight.id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
    await stop(flight.id);
    expect((await call('DELETE', `/flights/${flight.id}/worktree`)).status).toBe(200);
    expect(registry.info(flight.id).worktreeRemoved).toBe(true);
    for (const action of ['resume', 'restart']) {
      const res = await call('POST', `/flights/${flight.id}/${action}`);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe(`this flight's worktree was removed: ${flight.cwd}`);
    }
    expect(registry.list().map((f) => f.id)).toEqual([flight.id]);
  });

  it('will not start a flight whose worktree was removed while its folder was checked (#239)', async () => {
    for (const action of ['resume', 'restart']) {
      const flight = await launch(action);
      registry.hook(flight.id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
      await stop(flight.id);
      const folder = slowFolder();
      const started = call('POST', `/flights/${flight.id}/${action}`);
      await vi.waitFor(() => expect(folder.asked()).toBe(1));
      registry.clearWorktree(flight.id);
      folder.answer();
      const res = await started;
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe(`this flight's worktree was removed: ${flight.cwd}`);
      expect(registry.list().some((f) => f.id === flight.id)).toBe(true);
    }
  });

  it('shows no repo in the Git view once a flight’s worktree was removed (#235)', async () => {
    const flight = await launch('api');
    await stop(flight.id);
    expect((await call('DELETE', `/flights/${flight.id}/worktree`)).status).toBe(200);
    // Its folder left behind, inside another repo: that repo is not the flight's.
    mkdirSync(flight.cwd, { recursive: true });
    git(path.dirname(flight.cwd), 'init', '-q');
    const summary = await call('GET', `/flights/${flight.id}/git`);
    expect(summary.status).toBe(200);
    expect(await summary.json()).toBeNull();
    expect((await call('GET', `/flights/${flight.id}/git/pr`)).status).toBe(404);
  });

  it('removes a new worktree when its flight fails to start, but not a reused one', async () => {
    const tree = path.join(dataDir, '.flights', 'My Repo', 'api');
    isDir = false;
    const failed = await call('POST', '/flights', {
      cwd: repo,
      name: 'api',
      worktree: { branch: 'flight/api' },
    });
    expect(failed.status).toBe(400);
    expect(existsSync(tree)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('flight/api');

    isDir = true;
    const flight = await launch('api');
    await stop(flight.id);
    spawnError = new Error('claude was not found on PATH');
    const again = await call('POST', '/flights', {
      cwd: repo,
      name: 'api',
      worktree: { branch: 'flight/api' },
    });
    expect(again.status).toBe(400);
    expect(existsSync(tree)).toBe(true);
  });

  it('clears every exited flight that shared a removed worktree', async () => {
    const first = await launch('api');
    await stop(first.id);
    const again = await launch('api');
    expect(again.cwd).toBe(first.cwd);
    await stop(again.id);
    expect((await call('DELETE', `/flights/${first.id}/worktree`)).status).toBe(200);
    expect(registry.info(first.id).worktreeRemoved).toBe(true);
    expect(registry.info(again.id).worktreeRemoved).toBe(true);
  });

  it('refuses to remove a worktree a plain running flight is in, from either route', async () => {
    const flight = await launch('api');
    await stop(flight.id);
    const plain = await call('POST', '/flights', { cwd: flight.cwd, name: 'plain' });
    expect(plain.status).toBe(201);
    const fromRow = await call('DELETE', `/flights/${flight.id}/worktree`);
    expect(fromRow.status).toBe(409);
    expect((await fromRow.json()).error).toMatch(/plain is running/);
    const fromSettings = await call('POST', '/worktrees/remove', { repo, path: flight.cwd });
    expect(fromSettings.status).toBe(409);
    expect(existsSync(flight.cwd)).toBe(true);
  });

  it('refuses a second flight in a worktree a running flight is in (#379)', async () => {
    const first = await launch('api');
    // "api." makes the same folder and the same branch as "api".
    const second = await call('POST', '/flights', {
      cwd: repo,
      name: 'api.',
      worktree: { branch: 'flight/api' },
    });
    expect(second.status).toBe(409);
    expect((await second.json()).error).toMatch(/api is already running in the worktree/);
    expect(registry.list().filter((f) => f.cwd === first.cwd)).toHaveLength(1);
    // Once it has stopped, starting in its worktree again is fine (#305).
    await stop(first.id);
    expect((await launch('api')).cwd).toBe(first.cwd);
  });

  it('removes a clean worktree without force', async () => {
    const flight = await launch('api');
    await stop(flight.id);
    expect((await call('DELETE', `/flights/${flight.id}/worktree`)).status).toBe(200);
    expect(existsSync(flight.cwd)).toBe(false);
  });

  it('lists and removes a worktree left by a closed flight, never one in use or not a launch one', async () => {
    const saved = {
      name: 'daily',
      flights: [{ name: 'api', repoPath: repo, worktree: { branch: 'flight/api' } }],
    };
    expect((await call('PUT', '/launches', { launches: [saved] })).status).toBe(200);
    const flight = await launch('api');
    const elsewhere = path.join(dataDir, 'elsewhere');
    git(repo, 'worktree', 'add', '-q', '-b', 'mine', elsewhere);
    const remove = (body: object) => call('POST', '/worktrees/remove', body);

    const running = await (await call('GET', '/worktrees')).json();
    expect(running).toEqual([
      { repo, path: flight.cwd, branch: 'flight/api', changes: 0, inUse: true },
    ]);
    const busy = await remove({ repo, path: flight.cwd });
    expect(busy.status).toBe(409);

    await stop(flight.id);
    expect((await call('DELETE', `/flights/${flight.id}`)).status).toBe(200);
    writeFileSync(path.join(flight.cwd, 'notes.md'), 'draft\n');
    const left = await (await call('GET', '/worktrees')).json();
    expect(left).toEqual([
      { repo, path: flight.cwd, branch: 'flight/api', changes: 1, inUse: false },
    ]);

    expect((await remove({ repo, path: repo })).status).toBe(404);
    expect((await remove({ repo, path: elsewhere, force: true })).status).toBe(404);
    expect(existsSync(elsewhere)).toBe(true);
    const kept = await remove({ repo, path: flight.cwd });
    expect(kept.status).toBe(409);
    expect(await kept.json()).toEqual({ error: 'It has uncommitted changes.', changes: 1 });
    expect((await remove({ repo, path: flight.cwd, force: true })).status).toBe(200);
    expect(existsSync(flight.cwd)).toBe(false);
    expect(git(repo, 'branch', '--list', 'flight/api')).toContain('flight/api');
    expect(await (await call('GET', '/worktrees')).json()).toEqual([]);
  });

  it('puts started folders in Recent, a worktree flight as its repo, and removes one', async () => {
    const plain = path.join(dataDir, 'plain');
    mkdirSync(plain);
    expect(await (await call('GET', '/recent')).json()).toEqual([]);
    expect((await call('POST', '/flights', { cwd: plain })).status).toBe(201);
    const api = await launch('api');
    await stop(api.id);
    expect((await call('POST', `/flights/${api.id}/restart`)).status).toBe(201);
    const listed = await (await call('GET', '/recent')).json();
    expect(listed).toEqual([
      { path: repo, exists: true },
      { path: plain, exists: true },
    ]);
    // What a restarted daemon reads.
    expect(await new RecentStore(path.join(dataDir, 'recent.json')).get()).toEqual([repo, plain]);

    expect((await call('DELETE', '/recent')).status).toBe(400);
    const left = await call('DELETE', `/recent?path=${encodeURIComponent(repo)}`);
    expect(await left.json()).toEqual([{ path: plain, exists: true }]);
    expect((await call('PUT', '/recent', [])).status).toBe(405);
  });

  it('still lists a worktree from an ad hoc launch after its flight is closed and a restart', async () => {
    const flight = await launch('api');
    await stop(flight.id);
    expect((await call('DELETE', `/flights/${flight.id}`)).status).toBe(200);
    expect(registry.list()).toEqual([]);
    const file = path.join(dataDir, 'worktree-repos.json');
    // What a restarted daemon reads.
    expect(await new WorktreeRepoStore(file).get()).toEqual([repo]);

    expect(await (await call('GET', '/worktrees')).json()).toEqual([
      { repo, path: flight.cwd, branch: 'flight/api', changes: 0, inUse: false },
    ]);
    const res = await call('POST', '/worktrees/remove', { repo, path: flight.cwd });
    expect(res.status).toBe(200);
    expect(await (await call('GET', '/worktrees')).json()).toEqual([]);
    // A repo with no launch worktrees left is forgotten.
    expect(await new WorktreeRepoStore(file).get()).toEqual([]);
  });

  it('counts changes only in the worktree being removed', async () => {
    const api = await launch('api');
    const web = await launch('web');
    await stop(api.id);
    await stop(web.id);
    const changes = vi.spyOn(WorktreeService.prototype, 'changes');
    try {
      const res = await call('POST', '/worktrees/remove', { repo, path: api.cwd });
      expect(res.status).toBe(200);
      expect(changes.mock.calls.map(([w]) => w.path)).toEqual([api.cwd]);
    } finally {
      changes.mockRestore();
    }
    expect(await (await call('GET', '/worktrees')).json()).toEqual([
      { repo, path: web.cwd, branch: 'flight/web', changes: 0, inUse: false },
    ]);
  });
});

describe('missions API (#341)', () => {
  let repo: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    });
  const start = (body: object) =>
    call('POST', '/missions', { repo, goal: 'Add refunds.', ...body });
  const directors = async () =>
    FlightList.parse(await (await call('GET', '/flights')).json()).filter(
      (f) => f.role === 'director',
    );

  beforeEach(() => {
    repo = path.join(dataDir, 'My Repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'README.md'), 'hi\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
  });

  it('starts a Director in a worktree, and offers what it used to the next mission in the repo', async () => {
    const res = await start({
      name: 'Refunds',
      args: ['--model', 'opus'],
      cap: 3,
      testCommand: 'pnpm test',
    });
    expect(res.status).toBe(201);
    const { mission, director } = CreateMissionResponse.parse(await res.json());
    expect(mission).toMatchObject({ name: 'Refunds', repo, base: 'main', directorId: director.id });
    expect((await directors()).map((f) => f.id)).toEqual([director.id]);
    expect(git(director.cwd, 'branch', '--show-current').trim()).toBe(landingBranch('Refunds'));

    const defaults = await call('GET', `/missions/repo-defaults?repo=${encodeURIComponent(repo)}`);
    expect(defaults.status).toBe(200);
    expect(await defaults.json()).toEqual({ model: 'opus', cap: 3, testCommand: 'pnpm test' });
    expect(await (await call('GET', '/missions/repo-defaults')).json()).toEqual({});
  });

  it('refuses a start outside a repo, with a bad body or plan, or when claude cannot start', async () => {
    const outside = await call('POST', '/missions', { repo: NOT_A_REPO, goal: 'Add refunds.' });
    expect(outside.status).toBe(400);
    expect((await outside.json()).error).toMatch(/not in a git repo/);
    expect((await call('POST', '/missions', { repo })).status).toBe(400);
    const crew = { summary: '', members: [{ name: 'director', task: 'Lead.', owns: [] }] };
    const planned = await start({ crew });
    expect(planned.status).toBe(400);
    expect((await planned.json()).error).toMatch(/cannot be a member's name/);
    spawnError = new Error('claude was not found on PATH');
    const failed = await start({ name: 'Refunds' });
    expect(failed.status).toBe(400);
    expect((await failed.json()).error).toMatch(/not found on PATH/);
    expect(missions.list()).toEqual([]);
    expect(await directors()).toEqual([]);
  });

  it('answers 409 to a second mission of the same name while the first runs (#327)', async () => {
    expect((await start({ name: 'Refunds' })).status).toBe(201);
    const again = await start({ name: 'Refunds' });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toMatch(/already running/);
    expect(await directors()).toHaveLength(1);
  });

  it('reads what started a mission, to start another like it, and nothing else (#362)', async () => {
    const res = await start({
      name: 'Refunds',
      args: ['--model', 'opus'],
      cap: 3,
      testCommand: 'pnpm test',
    });
    const { mission } = CreateMissionResponse.parse(await res.json());
    const again = await call('GET', `/missions/${mission.id}/request`);
    expect(again.status).toBe(200);
    const body = CreateMissionRequest.parse(await again.json());
    expect(body).toMatchObject({
      repo,
      args: ['--model', 'opus'],
      cap: 3,
      testCommand: 'pnpm test',
    });
    // A new mission takes its own name and base.
    expect(body).not.toHaveProperty('name');
    expect(body).not.toHaveProperty('base');
    expect(missions.list()).toHaveLength(1);
    expect(
      (await call('GET', '/missions/7c9e6679-7425-40de-944b-e07fc1f90ae7/request')).status,
    ).toBe(404);
  });

  it('starts a mission with the name of one the user abandoned (#365)', async () => {
    const first = CreateMissionResponse.parse(await (await start({ name: 'Refunds' })).json());
    expect((await call('POST', `/missions/${first.mission.id}/abandon`)).status).toBe(200);
    const again = await start({ name: 'Refunds' });
    expect(again.status).toBe(201);
    // Abandoning deleted its branches, which held no work, so the name is free again.
    const second = CreateMissionResponse.parse(await again.json());
    expect(second.mission.name).toBe('Refunds');
    expect((await directors()).map((f) => f.id)).toContain(second.director.id);
  });

  it('answers 404 for an unknown mission, and 409 for an approval before any plan', async () => {
    const plan = { summary: '', members: [{ name: 'api', task: 'Endpoint.', owns: [] }] };
    const unknown = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    expect((await call('POST', `/missions/${unknown}/approve`, { plan })).status).toBe(404);
    expect((await call('POST', `/missions/${unknown}/change`, { text: 'smaller' })).status).toBe(
      404,
    );
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: false,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const early = await call('POST', `/missions/${id}/approve`, { plan });
    expect(early.status).toBe(409);
    expect((await early.json()).error).toMatch(/has not proposed a plan yet/);
    expect(missions.get(id)?.approved).toBe(false);
  });

  it('passes an ask for changes to the Director and logs it, approving nothing', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: { summary: '', members: [{ name: 'api', task: 'Endpoint.', owns: [] }] },
      approved: false,
      owners: [],
      createdAt: 1,
      landedAt: null,
    });
    const director = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      role: 'director',
      name: 'Flight Director',
    });
    const typed = () => ptys.at(-1)?.writes.join('') ?? '';
    await call(
      'POST',
      `/hooks/${director.id}`,
      { hook_event_name: 'Stop' },
      hookTokens.get(director.id),
    );
    expect((await call('POST', `/missions/${id}/change`, {})).status).toBe(400);
    expect(typed()).toBe('');

    const res = await call('POST', `/missions/${id}/change`, { text: 'smaller' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, approved: false });
    expect(missions.get(id)?.approved).toBe(false);
    expect(typed()).toContain('The user wants changes to the plan: smaller');
    const log = await (await call('GET', `/missions/${id}/log`)).json();
    expect(log).toContainEqual(
      expect.objectContaining({ kind: 'plan', text: 'You asked for changes: smaller' }),
    );
  });
});

describe('stop, resume, and close', () => {
  /** A stopped flight's exit is recorded once its mirror terminal has caught up. */
  const exited = (id: string) => vi.waitFor(() => expect(registry.info(id).exit).not.toBeNull());

  it('stops a flight, resumes it in place with the same session, then closes it', async () => {
    const first = registry.create(previous.cwd, {
      args: ['--model', 'opus'],
      muted: true,
      name: 'api',
      color: '#123456',
      worktree: previous.worktree,
    });
    registry.hook(first.id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
    expect((await call('DELETE', `/flights/${first.id}`)).status).toBe(409);
    expect((await call('POST', `/flights/${first.id}/resume`)).status).toBe(409);

    expect((await call('POST', `/flights/${first.id}/stop`)).status).toBe(200);
    await exited(first.id);
    expect(registry.info(first.id)).toMatchObject({ status: 'exited', stopped: true });

    const res = await call('POST', `/flights/${first.id}/resume`);
    expect(res.status).toBe(201);
    const next = await res.json();
    expect(next).toMatchObject({
      cwd: previous.cwd,
      muted: true,
      name: 'api',
      color: '#123456',
      worktree: previous.worktree,
    });
    expect(spawnedArgs.at(-1)).toEqual(['--resume', SESSION, '--model', 'opus']);
    expect(registry.list().map((f) => f.id)).toEqual([next.id]);

    expect((await call('POST', `/flights/${next.id}/stop`)).status).toBe(200);
    await exited(next.id);
    expect((await call('DELETE', `/flights/${next.id}`)).status).toBe(200);
    expect(registry.list()).toEqual([]);
    expect((await call('DELETE', `/flights/${next.id}`)).status).toBe(404);
  });

  it('will not resume an exited flight that never had a conversation', async () => {
    const quiet = registry.create(previous.cwd);
    await call('POST', `/flights/${quiet.id}/stop`);
    await exited(quiet.id);
    expect((await call('POST', `/flights/${quiet.id}/resume`)).status).toBe(409);
  });

  it('starts an exited flight again with its settings and a new conversation', async () => {
    const first = registry.create(previous.cwd, {
      args: ['--model', 'opus'],
      muted: true,
      name: 'api',
      color: '#123456',
      worktree: previous.worktree,
      prompt: 'fix the tests',
    });
    expect((await call('POST', `/flights/${first.id}/restart`)).status).toBe(409);
    await call('POST', `/flights/${first.id}/stop`);
    await exited(first.id);

    const res = await call('POST', `/flights/${first.id}/restart`);
    expect(res.status).toBe(201);
    const next = await res.json();
    expect(next).toMatchObject({
      cwd: previous.cwd,
      muted: true,
      name: 'api',
      color: '#123456',
      worktree: previous.worktree,
      promptPending: false,
    });
    expect(spawnedArgs.at(-1)).toEqual(['--model', 'opus']);
    expect(registry.list().map((f) => f.id)).toEqual([next.id]);
  });

  it('keeps a member in its constellation from start through Start again', async () => {
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Checkout rework' };
    const res = await call('POST', '/flights', { cwd: previous.cwd, name: 'api', constellation });
    expect(res.status).toBe(201);
    const first = await res.json();
    expect(first.constellation).toEqual(constellation);
    await call('POST', `/flights/${first.id}/stop`);
    await exited(first.id);
    const next = await (await call('POST', `/flights/${first.id}/restart`)).json();
    expect(next.constellation).toEqual(constellation);
    const bad = await call('POST', '/flights', {
      cwd: previous.cwd,
      constellation: { id: 'not-a-uuid', name: 'x' },
    });
    expect(bad.status).toBe(400);
  });

  it('starts one flight when Start again is sent twice at once', async () => {
    const first = registry.create(previous.cwd, { name: 'api' });
    await call('POST', `/flights/${first.id}/stop`);
    await exited(first.id);
    const spawned = spawnedArgs.length;
    const answers = await Promise.all([
      call('POST', `/flights/${first.id}/restart`),
      call('POST', `/flights/${first.id}/restart`),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 404]);
    expect(spawnedArgs.length).toBe(spawned + 1);
    expect(registry.list()).toHaveLength(1);
  });

  it('starts one flight when two requests wait on a slow folder together (#186)', async () => {
    for (const action of ['restart', 'resume']) {
      const first = registry.create(previous.cwd, { name: 'api' });
      registry.hook(first.id, { hook_event_name: 'UserPromptSubmit', session_id: SESSION });
      await call('POST', `/flights/${first.id}/stop`);
      await exited(first.id);
      const spawned = spawnedArgs.length;
      // Both requests pass every check, then wait for the folder to answer.
      const folder = slowFolder();
      const both = [
        call('POST', `/flights/${first.id}/${action}`),
        call('POST', `/flights/${first.id}/${action}`),
      ];
      await vi.waitFor(() => expect(folder.asked()).toBe(2));
      folder.answer();
      const answers = await Promise.all(both);
      expect(answers.map((r) => r.status).sort(), action).toEqual([201, 404]);
      expect(spawnedArgs.length, action).toBe(spawned + 1);
      expect(registry.list(), action).toHaveLength(1);
      registry.stop(registry.list()[0]?.id ?? '');
      await vi.waitFor(() => expect(registry.list()[0]?.exit).not.toBeNull());
      registry.remove(registry.list()[0]?.id ?? '');
    }
  });

  it('answers other requests while a folder is slow to answer (#186)', async () => {
    const folder = slowFolder();
    const starting = call('POST', '/flights', { cwd: previous.cwd });
    await vi.waitFor(() => expect(folder.asked()).toBe(1));
    expect((await call('GET', '/flights')).status).toBe(200);
    expect(registry.list()).toEqual([]);
    folder.answer();
    expect((await starting).status).toBe(201);
  });

  it('keeps the error for a folder that is not there', async () => {
    isDir = false;
    const res = await call('POST', '/flights', { cwd: previous.cwd });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: `cwd is not a directory: ${previous.cwd}` });
    expect(spawnedArgs).toEqual([]);
  });
});

describe('worktree removal with a shared worktree', () => {
  it('refuses while another flight is running in the same worktree', async () => {
    const tree = { repo: previous.cwd, path: `${previous.cwd}-tree`, branch: 'flight/x' };
    const old = registry.create(previous.cwd, { worktree: tree });
    registry.create(previous.cwd, { worktree: tree, name: 'again' });
    await call('POST', `/flights/${old.id}/stop`);
    await vi.waitFor(() => expect(registry.info(old.id).exit).not.toBeNull());
    const res = await call('DELETE', `/flights/${old.id}/worktree`);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/again is running/);
  });
});

/** An open WebSocket to the daemon, with its messages queued in order. */
async function openSocket(query = `?token=${TOKEN}`) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws${query}`);
  const queue: ServerMessage[] = [];
  const waiting: ((msg: ServerMessage) => void)[] = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as ServerMessage;
    const next = waiting.shift();
    if (next) next(msg);
    else queue.push(msg);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return {
    ws,
    send: (msg: unknown) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)),
    next: () =>
      new Promise<ServerMessage>((resolve) => {
        const queued = queue.shift();
        if (queued) resolve(queued);
        else waiting.push(resolve);
      }),
    queued: () => [...queue],
  };
}

/** The HTTP status an upgrade attempt is refused with, or 'open' if it opens. */
function upgradeStatus(url: string): Promise<number | 'open'> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.once('open', () => {
      ws.close();
      resolve('open');
    });
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.once('error', () => resolve(0));
  });
}

/** The status line an upgrade request for `target`, sent as written, is answered with. */
function rawUpgrade(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(new URL(base).port), '127.0.0.1', () => {
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
      );
    });
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk.toString();
    });
    socket.on('close', () => resolve(answer.split('\r\n')[0] ?? ''));
    socket.on('error', reject);
  });
}

describe('websocket', () => {
  it('refuses an upgrade without the token, with a wrong one, or on another path', async () => {
    const ws = base.replace('http', 'ws');
    expect(await upgradeStatus(`${ws}/ws`)).toBe(401);
    expect(await upgradeStatus(`${ws}/ws?token=${'x'.repeat(64)}`)).toBe(401);
    expect(await upgradeStatus(`${ws}/other?token=${TOKEN}`)).toBe(401);
    expect(await upgradeStatus(`${ws}/ws?token=${TOKEN}`)).toBe('open');
  });

  it('refuses an upgrade whose target is not a URL, and keeps serving', async () => {
    // Any local program can send this without the token; it must never stop the daemon.
    for (const target of ['//', '/\\', '//[']) {
      expect(await rawUpgrade(target)).toMatch(/^HTTP\/1\.1 401 /);
    }
    expect((await call('GET', '/flights')).status).toBe(200);
  });

  it('closes a socket that sends a frame over the limit, and keeps serving', async () => {
    const socket = await openSocket();
    const closed = new Promise<number>((resolve) => socket.ws.once('close', resolve));
    socket.ws.on('error', () => {});
    socket.send('x'.repeat(2 * 1024 * 1024));
    expect(await closed).toBe(1009);
    expect((await call('GET', '/flights')).status).toBe(200);
  });

  it('sends the flight list to a subscriber', async () => {
    const socket = await openSocket();
    socket.send({ type: 'subscribe-flights' });
    expect(await socket.next()).toEqual({ type: 'flights', flights: [] });
    socket.ws.close();
  });

  it('sends saved settings to subscribers, so pop-outs apply them', async () => {
    const socket = await openSocket();
    socket.send({ type: 'subscribe-flights' });
    await socket.next();
    // The missions list arrives even when empty, so a window knows it has been sent.
    expect(await socket.next()).toEqual({ type: 'missions', missions: [] });
    // So do the permission cards of flights in no mission.
    expect(await socket.next()).toEqual({ type: 'permissions', permissions: [] });
    // And every flight's question cards (#637).
    expect(await socket.next()).toEqual({ type: 'questions', questions: [] });
    // And the plan's usage as flights last reported it, none yet (#640).
    expect(await socket.next()).toEqual({ type: 'usage', usage: null });
    // And Claude Code's sign-in as last read (#335).
    expect(await socket.next()).toEqual({ type: 'sign-in', state: SIGN_IN_UNKNOWN });
    // And what the Assistant is asking (#393).
    expect(await socket.next()).toEqual({ type: 'assistant-asks', asks: [] });
    expect(await socket.next()).toEqual({
      type: 'assistant-level',
      state: { level: 'limited', pending: false },
    });
    // And the repeating quick action, off.
    expect(await socket.next()).toEqual({
      type: 'assistant-repeat',
      state: { repeat: null, pending: null, paused: null, nextAt: null, lastAt: null },
    });
    // And how many daemon errors the user has not seen (#524).
    expect(await socket.next()).toMatchObject({ type: 'daemon-errors' });
    // And Record a bug, not running (#521).
    expect(await socket.next()).toEqual({
      type: 'recording',
      state: { active: null, last: null },
    });
    const s = { terminalFontSize: 16 };
    expect((await call('PUT', '/settings', s)).status).toBe(200);
    expect(await socket.next()).toEqual({ type: 'settings', settings: s });
    socket.ws.close();
  });

  it('pushes board notes as members post them, and all of them to a new subscriber', async () => {
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' };
    const member = registry.create(previous.cwd, { constellation, name: 'api' });
    const own = hookTokens.get(member.id) as string;
    const socket = await openSocket();
    socket.send({ type: 'subscribe-flights' });
    await socket.next();
    const post = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'post_note', arguments: { text: 'I am changing login.ts' } },
    };
    expect((await call('POST', `/mcp/${member.id}`, post, own)).status).toBe(200);
    let msg = await socket.next();
    while (
      [
        'flights',
        'missions',
        'permissions',
        'questions',
        'usage',
        'sign-in',
        'assistant-asks',
        'assistant-level',
        'assistant-repeat',
        'daemon-errors',
        'recording',
      ].includes(msg.type)
    ) {
      msg = await socket.next();
    }
    expect(msg).toMatchObject({
      type: 'board-notes',
      constellationId: constellation.id,
      notes: [{ from: member.id, name: 'api', text: 'I am changing login.ts' }],
    });
    socket.ws.close();
    const later = await openSocket();
    later.send({ type: 'subscribe-flights' });
    expect(await later.next()).toMatchObject({ type: 'flights' });
    expect(await later.next()).toMatchObject({ type: 'board-notes', notes: [{ name: 'api' }] });
    later.ws.close();
  });

  it('answers bad messages and unknown flights with an error and keeps serving', async () => {
    const socket = await openSocket();
    socket.send('not json');
    expect(await socket.next()).toEqual({ type: 'error', message: 'invalid message' });
    socket.send({ type: 'nope' });
    expect(await socket.next()).toEqual({ type: 'error', message: 'invalid message' });
    socket.send({ type: 'attach', flightId: 'missing' });
    const unknown = await socket.next();
    expect(unknown.type === 'error' && unknown.message).toBe(
      'That flight is no longer on the board.',
    );
    socket.send({ type: 'subscribe-flights' });
    expect(await socket.next()).toMatchObject({ type: 'flights' });
    socket.ws.close();
  });

  it('handles each board frame in a turn of its own, so attaching many tiles never stalls (#595)', async () => {
    expect(WS_OPTIONS.allowSynchronousEvents).toBe(false);
    const flights = [1, 2, 3, 4, 5].map(() => registry.create(previous.cwd).id);
    const socket = await openSocket();
    // Something else on the loop between two attaches' snapshots gets its turn.
    let turns = 0;
    const tick = setInterval(() => turns++, 0);
    for (const flightId of flights) socket.send({ type: 'attach', flightId });
    for (const flightId of flights) {
      expect(await socket.next()).toMatchObject({ type: 'snapshot', flightId });
    }
    clearInterval(tick);
    expect(turns).toBeGreaterThan(0);
    socket.ws.close();
  });

  it('attaches to a flight, forwards input and resize, and stops sending after close', async () => {
    const { id } = registry.create(previous.cwd);
    const pty = ptys[0];
    if (!pty) throw new Error('expected a PTY');
    const socket = await openSocket();
    socket.send({ type: 'attach', flightId: id });
    expect(await socket.next()).toMatchObject({ type: 'snapshot', flightId: id });
    socket.send({ type: 'input', flightId: id, data: 'hi' });
    socket.send({ type: 'resize', flightId: id, cols: 100, rows: 30 });
    // Messages are handled in order, so once this one is answered the two above were handled.
    socket.send({ type: 'nope' });
    await socket.next();
    expect(pty.writes).toEqual(['hi']);
    expect(pty.sizes).toContainEqual([100, 30]);

    pty.print('first');
    expect(await socket.next()).toEqual({ type: 'output', flightId: id, data: 'first' });

    // Closing detaches the socket's subscriber from every flight, so output no longer goes to it.
    const detached = new Promise<void>((resolve) => {
      const detachAll = registry.detachAll.bind(registry);
      registry.detachAll = (sub) => {
        detachAll(sub);
        resolve();
      };
    });
    socket.ws.close();
    await detached;
    const other = await openSocket();
    other.send({ type: 'attach', flightId: id });
    expect(await other.next()).toMatchObject({ type: 'snapshot' });
    pty.print('second');
    expect(await other.next()).toEqual({ type: 'output', flightId: id, data: 'second' });
    expect(socket.queued()).toEqual([]);
    other.ws.close();
  });
});

describe('websocket set-name in a mission', () => {
  it('keeps the name of a mission flight, which ownership goes by', async () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    await missions.add({
      id,
      name: 'Refunds',
      goal: 'Add refunds.',
      repo: previous.cwd,
      base: 'main',
      args: [],
      cap: 6,
      plan: null,
      approved: true,
      owners: [{ path: 'src/api', member: 'api' }],
      createdAt: 1,
      landedAt: null,
    });
    const api = registry.create(previous.cwd, {
      constellation: { id, name: 'Refunds' },
      name: 'api',
    });
    const other = registry.create(previous.cwd, { name: 'solo' });
    const socket = await openSocket();
    socket.send({ type: 'set-name', flightId: api.id, name: 'backend' });
    socket.send({ type: 'set-name', flightId: other.id, name: 'renamed' });
    socket.send({ type: 'nope' });
    expect(await socket.next()).toEqual({ type: 'error', message: 'invalid message' });
    expect(registry.info(api.id).name).toBe('api');
    expect(registry.info(other.id).name).toBe('renamed');
    socket.ws.close();
  });
});

describe('websocket seen, set-muted, set-name, and detach', () => {
  it('marks a finished flight seen, mutes and renames it, and stops output after detach', async () => {
    const { id } = registry.create(previous.cwd);
    const pty = ptys[0];
    if (!pty) throw new Error('expected a PTY');
    expect((await call('POST', `/hooks/${id}`, { hook_event_name: 'Stop' })).status).toBe(200);
    expect(registry.info(id).status).toBe('done');
    const socket = await openSocket();
    // Messages are handled in order, so once the invalid one is answered the ones before it were.
    const handled = async () => {
      socket.send({ type: 'nope' });
      expect(await socket.next()).toEqual({ type: 'error', message: 'invalid message' });
    };

    socket.send({ type: 'seen', flightId: id });
    socket.send({ type: 'set-muted', flightId: id, muted: true });
    socket.send({ type: 'set-name', flightId: id, name: 'api tests' });
    await handled();
    expect(registry.info(id)).toMatchObject({ status: 'idle', muted: true, name: 'api tests' });
    // An empty name is not a name; null goes back to the folder name.
    socket.send({ type: 'set-name', flightId: id, name: '  ' });
    expect(await socket.next()).toEqual({ type: 'error', message: 'invalid message' });
    socket.send({ type: 'set-name', flightId: id, name: null });
    await handled();
    expect(registry.info(id).name).toBeNull();

    socket.send({ type: 'attach', flightId: id });
    expect(await socket.next()).toMatchObject({ type: 'snapshot', flightId: id });
    socket.send({ type: 'detach', flightId: id });
    await handled();
    pty.print('after detach');
    await handled();
    expect(socket.queued()).toEqual([]);
    socket.ws.close();
  });
});

describe('prompt API', () => {
  it('types one prompt into idle flights, skips the rest, and validates the body', async () => {
    const idle = registry.create(previous.cwd).id;
    const busy = registry.create(previous.cwd).id;
    await call('POST', `/hooks/${idle}`, { hook_event_name: 'SessionStart' });
    await call('POST', `/hooks/${busy}`, { hook_event_name: 'UserPromptSubmit' });
    const res = await call('POST', '/prompt', { flightIds: [idle, busy, 'nope'], prompt: 'go on' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sent: [idle],
      skipped: [
        { id: busy, status: 'working' },
        { id: 'nope', status: null },
      ],
    });
    expect(ptys[0]?.writes).toEqual([promptPaste('go on')]);
    expect(ptys[1]?.writes).toEqual([]);
    expect((await call('POST', '/prompt', { flightIds: [], prompt: 'x' })).status).toBe(400);
    expect((await call('POST', '/prompt', { flightIds: [idle], prompt: '  ' })).status).toBe(400);
    expect((await call('GET', '/prompt')).status).toBe(405);
  });
});

describe('filenames API', () => {
  it("lists the names of the files under a flight's root", async () => {
    const { id } = registry.create(previous.cwd);
    const res = await call('GET', `/flights/${id}/filenames`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ root: previous.cwd, paths: [], truncated: false });
    expect((await call('POST', `/flights/${id}/filenames`)).status).toBe(404);
  });
});

describe('unknown flights', () => {
  it('answers 404 on every flight route', async () => {
    const routes: [string, string, unknown?][] = [
      ['PUT', '/flights/nope/file?path=a.ts', { text: 'x', baseHash: 'h' }],
      ['GET', '/flights/nope/files'],
      ['GET', '/flights/nope/filenames'],
      ['GET', '/flights/nope/git'],
      ['DELETE', '/flights/nope/worktree'],
      ['POST', '/flights/nope/stop'],
      ['POST', '/flights/nope/resume'],
      ['POST', '/flights/nope/restart'],
      ['DELETE', '/flights/nope'],
    ];
    for (const [method, route, body] of routes) {
      const res = await call(method, route, body);
      expect({ route, status: res.status }).toEqual({ route, status: 404 });
      expect(await res.json()).toEqual({ error: 'That flight is no longer on the board.' });
    }
  });
});

describe('HTTP limits', () => {
  it('refuses a layouts body over 1 MB and stores nothing', async () => {
    const big = { last: { blob: 'x'.repeat(1024 * 1024) }, saved: [] };
    expect((await call('PUT', '/layouts', big)).status).toBe(413);
    expect(await (await call('GET', '/layouts')).json()).toEqual({ last: null, saved: [] });
  });

  it('takes a file save over the 1 MB limit of other requests', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd save limit '));
    await writeFile(path.join(dir, 'big.txt'), 'old');
    try {
      const { id } = registry.create(dir);
      const read = await (await call('GET', `/flights/${id}/file?path=big.txt`)).json();
      const text = 'x'.repeat(1.5 * 1024 * 1024);
      const saved = await call('PUT', `/flights/${id}/file?path=big.txt`, {
        text,
        baseHash: read.hash,
      });
      expect(saved.status).toBe(200);
      expect((await (await call('GET', `/flights/${id}/file?path=big.txt`)).json()).text).toBe(
        text,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('answers a path that cannot be decoded with 400, never 500', async () => {
    // Nothing went wrong in the daemon. A flight route checks the token first, so without it
    // the answer there is still 401.
    expect((await call('DELETE', '/flights/%zz')).status).toBe(400);
    expect((await call('DELETE', '/flights/%zz', undefined, 'x'.repeat(64))).status).toBe(401);
    for (const target of ['/hooks/%zz', '/mcp/%zz', '//']) {
      for (const token of [TOKEN, 'x'.repeat(64)]) {
        const res = await call('POST', target, {}, token);
        expect([target, res.status]).toEqual([target, 400]);
      }
    }
  });

  it('answers a flight that cannot be stopped as a refusal, not a 500 (#399)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const flight = FlightInfo.parse(
        await (await call('POST', '/flights', { cwd: previous.cwd })).json(),
      );
      (ptys.at(-1) as PtyLike).kill = () => {
        throw new Error('Access is denied.');
      };
      const res = await call('POST', `/flights/${flight.id}/stop`);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('The flight could not be stopped: Access is denied.');
      expect(registry.info(flight.id).stopped).toBe(false);
      // The same refusals have the same status on every route: a folder that is not there is the
      // request's (400), an unknown flight a 404.
      isDir = false;
      expect((await call('POST', '/flights', { cwd: previous.cwd })).status).toBe(400);
      expect((await call('POST', '/flights/nope/stop')).status).toBe(404);
    } finally {
      logged.mockRestore();
    }
  });

  it('logs a failure of its own with the route, never the query, and answers 500 (#356)', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const answer = () => {
        const res = { headersSent: false, writeHead: vi.fn(), end: vi.fn() };
        return res;
      };
      const res = answer();
      const req = { method: 'GET', url: '/flights/a/files?path=C%3A%5Csecret' };
      const bug = new TypeError('x is not a function');
      answerFailure(res as never, bug, req as never);
      expect(res.writeHead).toHaveBeenCalledWith(500, expect.anything());
      expect(logged).toHaveBeenCalledWith('daemon: GET /flights/a/files failed:', bug);
      // The request's own mistake is not the daemon's: answered 400, not logged.
      logged.mockClear();
      answerFailure(answer() as never, new URIError('URI malformed'), req as never);
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it("logs a failed git write of the daemon's own, and no other refusal (#462)", () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const answer = () => ({ headersSent: false, writeHead: vi.fn(), end: vi.fn() });
      const req = { method: 'POST', url: '/flights?x=1' };
      const add = new GitError('fatal: could not create work tree dir');
      add.run = { args: ['worktree', 'add', '-b', 'f', 'D:\\wt', 'HEAD'], code: 128 };
      const res = answer();
      answerFailure(res as never, add, req as never);
      expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
      expect(warned).toHaveBeenCalledExactlyOnceWith(
        'daemon: POST /flights failed: git worktree add -b f D:\\wt HEAD ended with 128: fatal: could not create work tree dir',
      );
      // A read that failed, and a refusal with no git run, are answered and not logged.
      warned.mockClear();
      const read = new GitError('fatal: not a git repository');
      read.run = { args: ['rev-parse', '--show-toplevel'], code: 128 };
      answerFailure(answer() as never, read, req as never);
      answerFailure(answer() as never, new GitError('not a valid branch name: x'), req as never);
      expect(warned).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
    }
  });

  it('answers a CORS preflight with 204 and the allowed headers', async () => {
    const res = await fetch(`${base}/flights`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization');
  });
});

describe('detailed logging (#406)', () => {
  afterEach(async () => {
    trace.setLevel(undefined);
    trace.configure(null);
    vi.useRealTimers();
  });

  /** One request through traceRequest, and the lines it left. */
  const traced = (
    pathname: string,
    { status = 200, ms = 5, answered = true, level = 'debug' as 'debug' | 'trace' } = {},
  ) => {
    vi.useFakeTimers();
    // Turning it off drops what earlier requests left.
    trace.setLevel({ level });
    trace.setLevel(undefined);
    trace.setLevel({ level });
    const res = Object.assign(new EventEmitter(), {
      statusCode: status,
      writableFinished: answered,
    });
    traceRequest({ method: 'POST' } as never, res as never, pathname, 'other');
    vi.advanceTimersByTime(ms);
    res.emit('close');
    return trace.recent(3_600_000).filter((l) => l.c === 'http');
  };

  it('writes one line for a request, and none for a routine one that went well (#708)', () => {
    const [line, ...more] = traced('/flights');
    expect(more).toEqual([]);
    expect(line).toMatchObject({
      e: 'answer',
      d: { method: 'POST', path: '/flights', auth: 'other', status: 200, ms: 5 },
    });
    for (const quiet of ['/hooks/a', '/status-line/a', '/trace']) {
      expect(traced(quiet)).toEqual([]);
      expect(traced(quiet, { status: 401 })).toHaveLength(1);
      expect(traced(quiet, { ms: 1500 })).toHaveLength(1);
      expect(traced(quiet, { level: 'trace' })).toHaveLength(1);
    }
  });

  it('still shows a request that never got an answer (#708)', () => {
    expect(traced('/hooks/a', { answered: false }).map((l) => l.e)).toEqual(['never answered']);
    // Said while it still waits, too.
    expect(traced('/hooks/a', { ms: 40_000, answered: false }).map((l) => l.e)).toEqual([
      'not answered yet',
      'never answered',
    ]);
  });

  it('traces a session at its most detailed, with no token and nothing typed in the file', async () => {
    const logs = path.join(dataDir, 'logs');
    mkdirSync(logs, { recursive: true });
    trace.configure(logs);
    // The user turns it on: a settings save sets the level.
    expect((await call('PUT', '/settings', { logging: { level: 'trace' } })).status).toBe(200);
    const flight = registry.create(previous.cwd, { name: 'api' });
    const hookToken = hookTokens.get(flight.id) as string;
    await call(
      'POST',
      `/hooks/${flight.id}`,
      { hook_event_name: 'UserPromptSubmit', session_id: SESSION, prompt: 'SECRET-PROMPT-TEXT' },
      hookToken,
    );
    const socket = await openSocket();
    socket.send({ type: 'input', flightId: flight.id, data: 'SECRET-TYPED-TEXT' });
    await call('POST', '/prompt', { flightIds: [flight.id], prompt: 'SECRET-PROMPT-TWO' });
    // A window's own events arrive in a batch, with the app's token only.
    const batch = { events: [{ t: 1, proc: 'renderer', c: 'board', e: 'preset', d: { n: 4 } }] };
    expect((await call('POST', '/trace', batch)).status).toBe(200);
    expect((await call('POST', '/trace', batch, hookToken)).status).toBe(401);
    await vi.waitFor(async () => {
      await trace.flush();
      const text = readFileSync(trace.file() as string, 'utf8');
      expect(text).toContain('"e":"preset"');
      expect(text).toContain('"c":"http"');
      expect(text).toContain('"c":"hooks"');
    });
    socket.ws.close();
    await trace.flush();
    const text = readFileSync(trace.file() as string, 'utf8');
    for (const secret of [
      TOKEN,
      hookToken,
      'SECRET-PROMPT-TEXT',
      'SECRET-TYPED-TEXT',
      'SECRET-PROMPT-TWO',
    ]) {
      expect([secret.slice(0, 12), text.includes(secret)]).toEqual([secret.slice(0, 12), false]);
    }
  });

  it("traces an Assistant tool call's text as its length only, with content off (#623)", async () => {
    const logs = path.join(dataDir, 'logs');
    mkdirSync(logs, { recursive: true });
    trace.configure(logs);
    expect((await call('PUT', '/settings', { logging: { level: 'info' } })).status).toBe(200);
    const assistant = await (await call('POST', '/assistant/start')).json();
    const other = registry.create(previous.cwd);
    const text = 'SECRET-TOOL-TEXT';
    await call(
      'POST',
      `/mcp/${assistant.id}`,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'prompt_flights', arguments: { flights: [other.id], text, why: 'test' } },
      },
      hookTokens.get(assistant.id) as string,
    );
    await vi.waitFor(async () => {
      await trace.flush();
      expect(readFileSync(trace.file() as string, 'utf8')).toContain('prompt_flights answered');
    });
    const lines = readFileSync(trace.file() as string, 'utf8');
    expect(lines).not.toContain(text);
    expect(lines).toContain(`"text":"[${text.length} chars]"`);
  });

  it('says why a websocket closed and why a turn failed (#686)', async () => {
    trace.setLevel({ level: 'debug' });
    const { ws } = await openSocket();
    ws.close(4001);
    const flight = registry.create(previous.cwd);
    await call(
      'POST',
      `/hooks/${flight.id}`,
      { hook_event_name: 'StopFailure', error: 'rate_limit', error_details: 'FREE-TEXT' },
      hookTokens.get(flight.id) as string,
    );
    const line = (c: string, e: string) =>
      trace.recent(60_000).findLast((l) => l.c === c && l.e === e);
    await vi.waitFor(() => expect(line('ws', 'close')?.d).toEqual({ closeCode: 4001 }));
    expect(line('hooks', 'StopFailure')?.d).toMatchObject({ error: 'rate_limit' });
    expect(JSON.stringify(trace.recent(60_000))).not.toContain('FREE-TEXT');
  });

  it("is the user's to turn on: the Assistant cannot change the level", async () => {
    const assistant = await (await call('POST', '/assistant/start')).json();
    const own = hookTokens.get(assistant.id) as string;
    // Even in Full, where set_settings works.
    expect((await call('POST', '/assistant/level', { level: 'full' })).status).toBe(200);
    const res = await call(
      'POST',
      `/mcp/${assistant.id}`,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'set_settings', arguments: { settings: { logging: { level: 'trace' } } } },
      },
      own,
    );
    const out = (await res.json()).result;
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/logging/);
    expect(trace.level()).toBe('off');
    await call('POST', '/assistant/level', { level: 'limited' });
  });
});
