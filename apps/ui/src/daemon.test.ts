import {
  AssistantAnswer,
  AssistantLevelRequest,
  AssistantRepeat,
  ContinueRequest,
  type DaemonConnection,
  type FlightInfo,
  MissionApproveRequest,
  MissionChangeRequest,
  PermissionAnswer,
  PhoneConfirmRequest,
  PhoneEnabledRequest,
  PromptFlightsRequest,
  RepeatConfirmRequest,
} from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dismissOneResumable,
  type FlightActions,
  flightActions,
  getSettings,
  gitApi,
  launchApi,
  REQUEST_TIMEOUT_MS,
  requestTimeout,
  SLOW_REQUEST_TIMEOUT_MS,
} from './daemon';

vi.mock('./phone', () => ({ forgetPhone: vi.fn() }));

const conn: DaemonConnection = { port: 51234, token: 't'.repeat(64), devCwds: [] };

const flight = (id: string, cwd: string): FlightInfo => ({
  id,
  cwd,
  args: [],
  pid: 1,
  exit: null,
  status: 'starting',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: null,
  color: '#4e94ce',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** Stub fetch with one handler; returns the calls it saw. */
function stubFetch(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('launchApi.start', () => {
  it('keeps going after a failed flight and names the failure', async () => {
    const calls = stubFetch((_url, init) => {
      const { cwd } = JSON.parse(String(init.body)) as { cwd: string };
      if (cwd === 'C:\\b') return json(400, { error: 'folder already exists: C:\\b' });
      return json(201, flight(cwd.slice(-1), cwd));
    });
    const result = await launchApi(conn).start([
      { name: 'a', repoPath: 'C:\\a' },
      { name: 'b', repoPath: 'C:\\b' },
      { name: 'c', repoPath: 'C:\\c' },
    ]);
    expect(result.started.map((f) => f.cwd)).toEqual(['C:\\a', 'C:\\c']);
    expect(result.failed).toEqual([{ name: 'b', error: 'folder already exists: C:\\b' }]);
    expect(calls).toHaveLength(3);
  });
});

describe('launchApi.removeWorktree', () => {
  it('returns 0 when removed and the change count on a 409', async () => {
    stubFetch(() => json(200, {}));
    expect(await launchApi(conn).removeWorktree('f1', false)).toBe(0);
    stubFetch(() => json(409, { error: 'uncommitted changes', changes: 3 }));
    expect(await launchApi(conn).removeWorktree('f1', false)).toBe(3);
  });

  it('throws the message of any other 409, and sends force=1 when forced', async () => {
    stubFetch(() => json(409, { error: 'not a worktree flight' }));
    await expect(launchApi(conn).removeWorktree('f1', false)).rejects.toThrow(
      'not a worktree flight',
    );
    const calls = stubFetch(() => json(200, {}));
    await launchApi(conn).removeWorktree('f 1', true);
    expect(calls[0]?.url).toBe('http://127.0.0.1:51234/flights/f%201/worktree?force=1');
    expect(calls[0]?.init.method).toBe('DELETE');
  });
});

describe('launchApi.removeLaunchWorktree', () => {
  it('posts the repo, path, and force, and returns the change count on a 409', async () => {
    const tree = {
      repo: 'D:\\My Repo',
      path: 'D:\\.flights\\My Repo\\api',
      branch: 'flight/api',
      changes: 2,
      inUse: false,
    };
    const calls = stubFetch(() => json(409, { error: 'uncommitted changes', changes: 2 }));
    expect(await launchApi(conn).removeLaunchWorktree(tree, false)).toBe(2);
    expect(calls[0]?.url).toBe('http://127.0.0.1:51234/worktrees/remove');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      repo: tree.repo,
      path: tree.path,
      force: false,
    });
    stubFetch(() => json(200, {}));
    expect(await launchApi(conn).removeLaunchWorktree(tree, true)).toBe(0);
  });
});

describe('launchApi recent folders', () => {
  it('lists, forgets one by path, and starts a plain flight in one', async () => {
    const folder = 'D:\\My Repo';
    const calls = stubFetch((_url, init) =>
      init.method === 'POST'
        ? json(201, flight('f1', folder))
        : json(200, init.method === 'DELETE' ? [] : [{ path: folder, exists: true }]),
    );
    const api = launchApi(conn);
    expect(await api.recent()).toEqual([{ path: folder, exists: true }]);
    expect(await api.forgetRecent(folder)).toEqual([]);
    expect(calls[1]?.url).toBe(`http://127.0.0.1:51234/recent?path=${encodeURIComponent(folder)}`);
    expect(calls[1]?.init.method).toBe('DELETE');
    expect((await api.startIn(folder)).id).toBe('f1');
    expect(JSON.parse(String(calls[2]?.init.body))).toEqual({ cwd: folder });
  });
});

describe('dismissOneResumable', () => {
  it('deletes one record and returns the ones still offered', async () => {
    const left = {
      id: 'b',
      cwd: 'D:\\My Repo',
      args: [],
      sessionId: 'deadbeef-0000-4000-8000-000000000001',
      savedAt: 1,
    };
    const calls = stubFetch(() => json(200, [left]));
    expect(await dismissOneResumable(conn, 'a 1')).toEqual([left]);
    expect(calls[0]?.url).toBe('http://127.0.0.1:51234/resumable/a%201');
    expect(calls[0]?.init.method).toBe('DELETE');
  });
});

describe('gitApi.saveFile', () => {
  it('reports a 409 as a conflict and throws the message of a 400', async () => {
    stubFetch(() => json(409, { conflict: true }));
    expect(await gitApi(conn).saveFile('f1', 'a.ts', 'x', 'h')).toEqual({ conflict: true });
    stubFetch(() => json(400, { error: 'cannot write inside .git: .git/config' }));
    await expect(gitApi(conn).saveFile('f1', '.git/config', 'x', 'h')).rejects.toThrow(
      'cannot write inside .git',
    );
  });
});

describe('request', () => {
  it('waits longer only where git may write a checkout (#620)', () => {
    expect(requestTimeout('GET', '/flights')).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeout('POST', '/flights')).toBe(SLOW_REQUEST_TIMEOUT_MS);
    expect(requestTimeout('POST', '/missions')).toBe(SLOW_REQUEST_TIMEOUT_MS);
    expect(requestTimeout('POST', '/worktrees/remove')).toBe(SLOW_REQUEST_TIMEOUT_MS);
    expect(requestTimeout('DELETE', '/flights/f1/worktree?force=1')).toBe(SLOW_REQUEST_TIMEOUT_MS);
    expect(requestTimeout('POST', '/prompt')).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeout('POST', '/missions/m%201/abandon')).toBe(SLOW_REQUEST_TIMEOUT_MS);
    expect(requestTimeout('POST', '/missions/m1/approve')).toBe(REQUEST_TIMEOUT_MS);
  });

  it('says the daemon did not answer when the wait runs out', async () => {
    const calls = stubFetch(() => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    await expect(getSettings(conn)).rejects.toThrow('FlightDirector did not answer in time');
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('says what a failure status means when the error body is not an error response (#655)', async () => {
    stubFetch(() => json(500, { nope: true }));
    await expect(getSettings(conn)).rejects.toThrow(
      /^FlightDirector could not do that because of a problem of its own/,
    );
    stubFetch(() => json(404, 'gone'));
    await expect(getSettings(conn)).rejects.toThrow('That is no longer there.');
  });

  it('sends the token as a bearer header', async () => {
    const calls = stubFetch(() => json(200, {}));
    await getSettings(conn);
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: `Bearer ${conn.token}` });
  });

  it('sends a phone whose token is refused back to its pairing screen, once', async () => {
    const { forgetPhone } = await import('./phone');
    const location = { pathname: '/m/', replace: vi.fn(), reload: vi.fn() };
    vi.stubGlobal('window', { location });
    stubFetch(() => json(401, { error: 'unauthorized' }));
    const phone = { ...conn, origin: 'https://pc.tailnet.ts.net:8443' };
    await expect(getSettings(phone)).rejects.toThrow('unauthorized');
    await expect(getSettings(phone)).rejects.toThrow('unauthorized');
    expect(forgetPhone).toHaveBeenCalledTimes(1);
    expect(location.replace).toHaveBeenCalledWith('/m/#removed');
    expect(location.reload).toHaveBeenCalledTimes(1);
  });
});

/** A uuid, as mission ids are. */
const MISSION = '0f8fad5b-d9cb-469f-a165-70867728950e';
const plan = { summary: 'two', members: [{ name: 'api', task: 'build the api', owns: [] }] };

/**
 * Each action, the request it sends, and the schema the daemon route reads its body with (#603).
 * An action whose answer this stub does not satisfy still sends its request first, which is what
 * this checks.
 */
const ROUTES: {
  name: string;
  act: (a: FlightActions) => Promise<unknown>;
  method: string;
  path: string;
  body?: { safeParse(value: unknown): { success: boolean } };
}[] = [
  { name: 'stop', act: (a) => a.stop('f 1'), method: 'POST', path: '/flights/f%201/stop' },
  { name: 'resume', act: (a) => a.resume('f1'), method: 'POST', path: '/flights/f1/resume' },
  { name: 'restart', act: (a) => a.restart('f1'), method: 'POST', path: '/flights/f1/restart' },
  { name: 'close', act: (a) => a.close('f1'), method: 'DELETE', path: '/flights/f1' },
  {
    name: 'prompt',
    act: (a) => a.prompt(['f1', 'f2'], 'go on', true),
    method: 'POST',
    path: '/prompt',
    body: PromptFlightsRequest,
  },
  {
    name: 'cancelQueued',
    act: (a) => a.cancelQueued('f1'),
    method: 'DELETE',
    path: '/flights/f1/queued',
  },
  {
    name: 'forgetRemembered',
    act: (a) => a.forgetRemembered('f1', 'r 1'),
    method: 'DELETE',
    path: '/flights/f1/remembered/r%201',
  },
  {
    name: 'forgetRemembered, all',
    act: (a) => a.forgetRemembered('f1', null),
    method: 'DELETE',
    path: '/flights/f1/remembered',
  },
  {
    name: 'continueAt',
    act: (a) => a.continueAt('f1', 1_800_000_000_000),
    method: 'POST',
    path: '/flights/f1/continue',
    body: ContinueRequest,
  },
  {
    name: 'continueAt null',
    act: (a) => a.continueAt('f1', null),
    method: 'DELETE',
    path: '/flights/f1/continue',
  },
  {
    name: 'approvePlan',
    act: (a) => a.approvePlan(MISSION, plan),
    method: 'POST',
    path: `/missions/${MISSION}/approve`,
    body: MissionApproveRequest,
  },
  {
    name: 'changePlan',
    act: (a) => a.changePlan(MISSION, 'one member, not two'),
    method: 'POST',
    path: `/missions/${MISSION}/change`,
    body: MissionChangeRequest,
  },
  {
    name: 'abandonMission',
    act: (a) => a.abandonMission(MISSION),
    method: 'POST',
    path: `/missions/${MISSION}/abandon`,
  },
  {
    name: 'forgetMission',
    act: (a) => a.forgetMission(MISSION),
    method: 'POST',
    path: `/missions/${MISSION}/forget`,
  },
  {
    name: 'pauseMission',
    act: (a) => a.pauseMission(MISSION, true),
    method: 'POST',
    path: `/missions/${MISSION}/pause`,
  },
  {
    name: 'pauseMission resume',
    act: (a) => a.pauseMission(MISSION, false),
    method: 'POST',
    path: `/missions/${MISSION}/resume`,
  },
  {
    name: 'answerPermission',
    act: (a) => a.answerPermission(MISSION, 'c 1', { decision: 'allow-mission' }),
    method: 'POST',
    path: `/missions/${MISSION}/permissions/c%201`,
    body: PermissionAnswer,
  },
  {
    name: 'answerFlightPermission',
    act: (a) => a.answerFlightPermission('c1', { decision: 'deny', reason: 'not that' }),
    method: 'POST',
    path: '/permissions/c1',
    body: PermissionAnswer,
  },
  { name: 'search', act: (a) => a.search('a b'), method: 'GET', path: '/search?q=a%20b' },
  { name: 'signIn', act: (a) => a.signIn(), method: 'POST', path: '/sign-in' },
  {
    name: 'startAssistant',
    act: (a) => a.startAssistant(),
    method: 'POST',
    path: '/assistant/start',
  },
  {
    name: 'answerAssistantAsk',
    act: (a) => a.answerAssistantAsk('k1', true),
    method: 'POST',
    path: '/assistant/asks/k1',
    body: AssistantAnswer,
  },
  {
    name: 'setAssistantLevel',
    act: (a) => a.setAssistantLevel('full'),
    method: 'POST',
    path: '/assistant/level',
    body: AssistantLevelRequest,
  },
  { name: 'phone.get', act: (a) => a.phone.get(), method: 'GET', path: '/phone' },
  {
    name: 'phone.setEnabled',
    act: (a) => a.phone.setEnabled(true),
    method: 'POST',
    path: '/phone/enabled',
    body: PhoneEnabledRequest,
  },
  {
    name: 'phone.startPairing',
    act: (a) => a.phone.startPairing(),
    method: 'POST',
    path: '/phone/pairing',
  },
  {
    name: 'phone.cancelPairing',
    act: (a) => a.phone.cancelPairing(),
    method: 'DELETE',
    path: '/phone/pairing',
  },
  {
    name: 'phone.confirm',
    act: (a) => a.phone.confirm(false),
    method: 'POST',
    path: '/phone/pairing/confirm',
    body: PhoneConfirmRequest,
  },
  {
    name: 'phone.remove',
    act: (a) => a.phone.remove('d 1'),
    method: 'DELETE',
    path: '/phone/devices/d%201',
  },
  {
    name: 'phone.removeAll',
    act: (a) => a.phone.removeAll(),
    method: 'DELETE',
    path: '/phone/devices',
  },
  {
    name: 'repeat.set',
    act: (a) => a.repeat.set({ action: 'check the board', minutes: 30 }),
    method: 'POST',
    path: '/assistant/repeat',
    body: AssistantRepeat,
  },
  { name: 'repeat.stop', act: (a) => a.repeat.stop(), method: 'DELETE', path: '/assistant/repeat' },
  {
    name: 'repeat.confirm',
    act: (a) => a.repeat.confirm(true),
    method: 'POST',
    path: '/assistant/repeat/confirm',
    body: RepeatConfirmRequest,
  },
  {
    name: 'repeat.resume',
    act: (a) => a.repeat.resume(),
    method: 'POST',
    path: '/assistant/repeat/resume',
  },
];

describe('flightActions', () => {
  it.each(ROUTES)('$name sends $method $path', async ({ act, method, path, body }) => {
    const calls = stubFetch(() => json(200, {}));
    await act(flightActions(conn)).catch(() => undefined);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`http://127.0.0.1:51234${path}`);
    expect(calls[0]?.init.method).toBe(method);
    if (body) expect(body.safeParse(JSON.parse(String(calls[0]?.init.body))).success).toBe(true);
    else expect(calls[0]?.init.body).toBeUndefined();
  });

  it('sends close with keepalive, so it finishes as the page goes', async () => {
    const calls = stubFetch(() => json(200, {}));
    await flightActions(conn).close('f1');
    expect(calls[0]?.init.keepalive).toBe(true);
    await flightActions(conn).stop('f1');
    expect(calls[1]?.init.keepalive).toBe(false);
  });

  it('leaves hold out of a prompt that is not held', async () => {
    const calls = stubFetch(() => json(200, {}));
    await flightActions(conn)
      .prompt(['f1'], 'go on')
      .catch(() => undefined);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ flightIds: ['f1'], prompt: 'go on' });
  });

  it('builds the Assistant log query from what is set', async () => {
    const calls = stubFetch(() => json(200, []));
    const actions = flightActions(conn);
    await actions.assistantLog({ tools: ['a', 'b'], outcome: 'refused', before: 5 });
    await actions.assistantLog();
    expect(calls.map((c) => c.url.slice('http://127.0.0.1:51234'.length))).toEqual([
      '/assistant/log?before=5&tools=a%2Cb&outcome=refused',
      '/assistant/log',
    ]);
  });
});
