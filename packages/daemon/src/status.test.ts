import { type FlightStatus, HookPayload } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  ASK_TOOL,
  automatedTurn,
  callOf,
  MAX_WAITING,
  nextResting,
  nextStatus,
  nextWaiting,
  type StatusEvent,
  type WaitingCall,
  withoutCall,
} from './status.js';

const hook = (hook_event_name: string, extra: Record<string, unknown> = {}): StatusEvent => ({
  type: 'hook',
  payload: { hook_event_name, ...extra },
});
const RUNNING = [{ type: 'subagent', description: 'Sleep 20 and reply' }];
const permission = hook('Notification', { notification_type: 'permission_prompt' });

describe('nextStatus', () => {
  it('runs a normal turn: start, prompt, finish, seen', () => {
    let s: FlightStatus = 'starting';
    s = nextStatus(s, hook('SessionStart', { source: 'startup' }));
    expect(s).toBe('idle');
    s = nextStatus(s, hook('UserPromptSubmit'));
    expect(s).toBe('working');
    s = nextStatus(s, hook('Stop'));
    expect(s).toBe('done');
    s = nextStatus(s, { type: 'seen' });
    expect(s).toBe('idle');
  });

  it('goes to needs-you on a permission prompt and back to working on the next tool event', () => {
    expect(nextStatus('working', permission)).toBe('needs-you');
    expect(nextStatus('needs-you', hook('PreToolUse'))).toBe('working');
    expect(nextStatus('needs-you', hook('PostToolUse'))).toBe('working');
    expect(nextStatus('needs-you', hook('Stop'))).toBe('done');
  });

  it('goes to needs-you when Claude asks a question or an MCP server asks for input', () => {
    const ask = hook('PreToolUse', { tool_name: 'AskUserQuestion' });
    expect(nextStatus('working', ask)).toBe('needs-you');
    expect(nextStatus('needs-you', ask)).toBe('needs-you');
    // The answer arrives as the tool's result.
    expect(nextStatus('needs-you', hook('PostToolUse', { tool_name: 'AskUserQuestion' }))).toBe(
      'working',
    );
    const form = hook('Notification', { notification_type: 'elicitation_dialog' });
    expect(nextStatus('working', form)).toBe('needs-you');
    const url = hook('Notification', { notification_type: 'elicitation_url_dialog' });
    expect(nextStatus('working', url)).toBe('needs-you');
  });

  it('counts agent_needs_input only in a running turn, where the turn ends it', () => {
    const input = hook('Notification', { notification_type: 'agent_needs_input' });
    expect(nextStatus('working', input)).toBe('needs-you');
    expect(nextStatus('needs-you', input)).toBe('needs-you');
    expect(nextStatus('done', input)).toBe('done');
    expect(nextStatus('idle', input)).toBe('idle');
    expect(nextStatus('background', input)).toBe('background');
  });

  it('ends a turn at once on Interrupt: idle when the user stopped it, done otherwise', () => {
    const esc = hook('Interrupt', { source: 'user', reason: 'stop' });
    expect(nextStatus('working', esc)).toBe('idle');
    expect(nextStatus('needs-you', esc)).toBe('idle');
    const system = hook('Interrupt', { source: 'system', reason: 'other' });
    expect(nextStatus('working', system)).toBe('done');
    expect(nextStatus('working', hook('Interrupt'))).toBe('done');
    // A turn already over is left as it is.
    for (const s of ['done', 'idle', 'background', 'scheduled', 'paused', 'starting'] as const) {
      expect(nextStatus(s, esc)).toBe(s);
    }
  });

  it('tells a turn Claude Code started itself from a prompt', () => {
    const p = (prompt: unknown) => ({ hook_event_name: 'UserPromptSubmit', prompt });
    expect(automatedTurn(p('<task-notification>\n<task-id>a1</task-id>'))).toBe(true);
    expect(automatedTurn(p('  <task-notification>'))).toBe(true);
    expect(automatedTurn(p('fix the <task-notification> parser'))).toBe(false);
    expect(automatedTurn(p(undefined))).toBe(false);
    expect(automatedTurn(p(42))).toBe(false);
  });

  it('ignores tool events outside needs-you', () => {
    expect(nextStatus('working', hook('PreToolUse'))).toBe('working');
    expect(nextStatus('done', hook('PostToolUse'))).toBe('done');
  });

  it('ends a turn on the idle reminder, which is all an Esc interrupt leaves behind', () => {
    const idlePing = hook('Notification', { notification_type: 'idle_prompt' });
    expect(nextStatus('working', idlePing)).toBe('done');
    expect(nextStatus('needs-you', idlePing)).toBe('done');
    expect(nextStatus('done', idlePing)).toBe('done');
    expect(nextStatus('idle', idlePing)).toBe('idle');
    expect(nextStatus('starting', idlePing)).toBe('starting');
  });

  it('ignores other notification types', () => {
    expect(nextStatus('working', hook('Notification'))).toBe('working');
    expect(nextStatus('working', hook('Notification', { notification_type: 'auth_success' }))).toBe(
      'working',
    );
  });

  it('only lets SessionStart end starting, since /clear and compaction also fire it', () => {
    expect(nextStatus('working', hook('SessionStart', { source: 'compact' }))).toBe('working');
    expect(nextStatus('done', hook('SessionStart', { source: 'clear' }))).toBe('done');
  });

  it('marks only done flights as seen', () => {
    expect(nextStatus('needs-you', { type: 'seen' })).toBe('needs-you');
    expect(nextStatus('working', { type: 'seen' })).toBe('working');
  });

  it('maps the PTY exit code, and nothing moves an exited flight', () => {
    expect(nextStatus('working', { type: 'exit', exitCode: 0 })).toBe('exited');
    expect(nextStatus('needs-you', { type: 'exit', exitCode: 1 })).toBe('error');
    expect(nextStatus('exited', hook('UserPromptSubmit'))).toBe('exited');
    expect(nextStatus('error', { type: 'seen' })).toBe('error');
    expect(nextStatus('exited', { type: 'exit', exitCode: 1 })).toBe('exited');
  });

  it('ignores unknown events', () => {
    expect(nextStatus('working', hook('SomeFutureEvent'))).toBe('working');
    expect(nextStatus('idle', hook('SessionEnd'))).toBe('idle');
  });
});

describe('background work (#544)', () => {
  // The payloads a real Claude Code 2.1.346 session sent: a background subagent and a background
  // shell, then the turn Claude Code starts by itself when they finish.
  const stop = (tasks: unknown): StatusEvent => ({
    type: 'hook',
    payload: HookPayload.parse({
      hook_event_name: 'Stop',
      background_tasks: tasks,
      session_crons: [],
    }),
  });
  const subagent = {
    id: 'a1',
    type: 'subagent',
    status: 'running',
    description: 'Sleep 20 and reply',
    agent_type: 'general-purpose',
  };
  const shell = {
    id: 'b2',
    type: 'shell',
    status: 'running',
    description: '',
    command: 'sleep 30',
  };

  it('stays background while that work runs, and is done after the turn it wakes ends', () => {
    let s: FlightStatus = 'working';
    s = nextStatus(s, stop([subagent, shell]));
    expect(s).toBe('background');
    // The subagent's own calls arrive after the Stop.
    s = nextStatus(s, hook('PreToolUse', { tool_name: 'Bash', agent_id: 'a1' }));
    s = nextStatus(s, hook('PostToolUse', { tool_name: 'Bash', agent_id: 'a1' }));
    s = nextStatus(s, hook('PostToolBatch', { agent_id: 'a1' }));
    s = nextStatus(s, hook('Notification', { notification_type: 'idle_prompt' }));
    s = nextStatus(s, { type: 'seen' });
    expect(s).toBe('background');
    s = nextStatus(s, hook('UserPromptSubmit', { prompt: '<task-notification>' }));
    expect(s).toBe('working');
    s = nextStatus(s, stop([]));
    expect(s).toBe('done');
  });

  it('is done when every entry has finished', () => {
    expect(nextStatus('working', stop([{ ...subagent, status: 'completed' }]))).toBe('done');
  });

  it('drops a malformed list or entry rather than the hook', () => {
    expect(nextStatus('working', stop('nope'))).toBe('done');
    expect(nextStatus('working', stop([null, 3, subagent]))).toBe('background');
  });

  it('keeps a few running entries, described, with a shell by its command', () => {
    const parsed = HookPayload.parse({
      hook_event_name: 'Stop',
      background_tasks: [shell, subagent],
    });
    // Anything that is not a shell comes first (#574), and a shell is told by its command.
    expect(parsed.background_tasks).toEqual([
      { type: 'subagent', description: 'Sleep 20 and reply' },
      { type: 'shell', description: 'sleep 30' },
    ]);
    const many = HookPayload.parse({
      hook_event_name: 'Stop',
      background_tasks: [shell, ...Array.from({ length: 9 }, () => subagent)],
    });
    expect(many.background_tasks).toHaveLength(5);
    expect(many.background_tasks?.every((t) => t.type === 'subagent')).toBe(true);
  });
});

describe('a schedule set in the session (#546)', () => {
  const stop = (crons: unknown): StatusEvent => ({
    type: 'hook',
    payload: HookPayload.parse({
      hook_event_name: 'Stop',
      background_tasks: [],
      session_crons: crons,
    }),
  });

  it('is scheduled after a Stop that lists one, and working when the turn it starts begins', () => {
    let s: FlightStatus = 'working';
    s = nextStatus(s, stop([{ id: 'c1', cron: '*/5 * * * *', prompt: 'check the build' }]));
    expect(s).toBe('scheduled');
    s = nextStatus(s, { type: 'seen' });
    s = nextStatus(s, hook('Notification', { notification_type: 'idle_prompt' }));
    expect(s).toBe('scheduled');
    s = nextStatus(s, hook('UserPromptSubmit'));
    expect(s).toBe('working');
    s = nextStatus(s, stop([]));
    expect(s).toBe('done');
  });

  it('counts a malformed list as none', () => {
    expect(nextStatus('working', stop('soon'))).toBe('done');
  });
});

describe('every status against every event', () => {
  // docs/SPEC.md, Status model, as one table: what each event makes of each live status. A row
  // names only the statuses it changes; the rest stay as they are.
  const live: FlightStatus[] = [
    'starting',
    'idle',
    'working',
    'needs-you',
    'background',
    'scheduled',
    'paused',
    'done',
  ];
  const all = (to: FlightStatus) => Object.fromEntries(live.map((s) => [s, to]));
  const rows: [string, StatusEvent, Partial<Record<FlightStatus, FlightStatus>>][] = [
    ['SessionStart', hook('SessionStart'), { starting: 'idle' }],
    ['UserPromptSubmit', hook('UserPromptSubmit'), all('working')],
    ['a permission prompt', permission, all('needs-you')],
    [
      'an MCP form',
      hook('Notification', { notification_type: 'elicitation_dialog' }),
      all('needs-you'),
    ],
    [
      'the idle reminder',
      hook('Notification', { notification_type: 'idle_prompt' }),
      { working: 'done', 'needs-you': 'done' },
    ],
    ['another notification', hook('Notification', { notification_type: 'auth_success' }), {}],
    ['a question', hook('PreToolUse', { tool_name: 'AskUserQuestion' }), all('needs-you')],
    ['PreToolUse', hook('PreToolUse', { tool_name: 'Bash' }), { 'needs-you': 'working' }],
    ['PostToolUse', hook('PostToolUse', { tool_name: 'Bash' }), { 'needs-you': 'working' }],
    [
      'PostToolUseFailure',
      hook('PostToolUseFailure', { tool_name: 'Bash' }),
      { 'needs-you': 'working' },
    ],
    ['PostToolBatch', hook('PostToolBatch'), { 'needs-you': 'working' }],
    ['Stop', hook('Stop'), all('done')],
    ['StopFailure', hook('StopFailure'), all('done')],
    [
      'Stop with background work running',
      hook('Stop', { background_tasks: RUNNING }),
      all('background'),
    ],
    ['Stop with none running', hook('Stop', { background_tasks: [] }), all('done')],
    ['Stop with a schedule set', hook('Stop', { session_crons: 1 }), all('scheduled')],
    [
      'StopFailure with a schedule set',
      hook('StopFailure', { session_crons: 2 }),
      all('scheduled'),
    ],
    [
      'Stop with work running and a schedule set',
      hook('Stop', { background_tasks: RUNNING, session_crons: 1 }),
      all('background'),
    ],
    ['Stop with no schedule', hook('Stop', { session_crons: 0 }), all('done')],
    ['SessionEnd', hook('SessionEnd'), {}],
    ['PermissionRequest', hook('PermissionRequest', { tool_name: 'Bash' }), all('needs-you')],
    ['seen', { type: 'seen' }, { done: 'idle' }],
    ['a permission answered in the app', { type: 'answered' }, { 'needs-you': 'working' }],
    ['a clean exit', { type: 'exit', exitCode: 0 }, all('exited')],
    ['a crash', { type: 'exit', exitCode: 3 }, all('error')],
    ['an exit after Stop', { type: 'exit', exitCode: 3, stopped: true }, all('exited')],
    [
      'a continue scheduled',
      { type: 'continue', scheduled: true },
      { done: 'paused', idle: 'paused' },
    ],
    ['a continue dropped', { type: 'continue', scheduled: false }, { paused: 'idle' }],
    [
      "Claude Code's auto-resume",
      hook('Notification', { notification_type: 'quota_auto_resume_fired' }),
      {},
    ],
  ];

  it.each(rows)('%s', (_, event, changes) => {
    for (const from of live)
      expect([from, nextStatus(from, event)]).toEqual([from, changes[from] ?? from]);
    // Nothing moves a flight that has ended.
    expect(nextStatus('exited', event)).toBe('exited');
    expect(nextStatus('error', event)).toBe('error');
  });
});

describe('calls waiting on the user', () => {
  const payload = (hook_event_name: string, extra: Record<string, unknown> = {}): HookPayload => ({
    hook_event_name,
    ...extra,
  });
  const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });
  /** Feed hook events in turn, as the registry does: the waiting calls first, then the status. */
  function run(events: HookPayload[], from: FlightStatus = 'working') {
    let status = from;
    let waiting: readonly WaitingCall[] = [];
    for (const p of events) {
      waiting = nextWaiting(waiting, p);
      const asking = waiting.some((w) => w.tool === ASK_TOOL);
      status = nextStatus(status, { type: 'hook', payload: p }, waiting.length, asking);
      if (status !== 'needs-you') waiting = [];
    }
    return { status, waiting: waiting.length };
  }

  it("goes to needs-you on a PermissionRequest and back on that call's PostToolUse", () => {
    const ask = payload('PermissionRequest', bash('git push'));
    expect(run([ask])).toEqual({ status: 'needs-you', waiting: 1 });
    expect(run([ask, payload('PostToolUse', bash('git push'))])).toEqual({
      status: 'working',
      waiting: 0,
    });
    // Allowed, then the tool failed: it ran, so nothing waits.
    expect(run([ask, payload('PostToolUseFailure', bash('git push'))]).status).toBe('working');
  });

  it('stays needs-you while one call still waits and another finishes (#174)', () => {
    const events = [
      payload('PermissionRequest', bash('git push')),
      // A parallel call, or a subagent's: allowed without a prompt, it starts and finishes.
      payload('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.ts' } }),
      payload('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.ts' } }),
      // The same tool with another input is another call.
      payload('PostToolUse', bash('git status')),
      payload('PostToolBatch', { agent_id: 'sub-1' }),
    ];
    expect(run(events)).toEqual({ status: 'needs-you', waiting: 1 });
    expect(run([...events, payload('PostToolUse', bash('git push'))]).status).toBe('working');
  });

  it('waits for every call that asked', () => {
    const first = payload('PermissionRequest', bash('git push'));
    const second = payload('PermissionRequest', { ...bash('rm -rf dist'), agent_id: 'sub-1' });
    expect(run([first, second, payload('PostToolUse', bash('git push'))])).toEqual({
      status: 'needs-you',
      waiting: 1,
    });
    expect(
      run([
        first,
        second,
        payload('PostToolUse', bash('git push')),
        payload('PostToolUse', bash('rm -rf dist')),
      ]).status,
    ).toBe('working');
  });

  it("takes a denied call off at the end of its agent's batch, since it sends no PostToolUse", () => {
    const main = payload('PermissionRequest', bash('git push'));
    const sub = payload('PermissionRequest', { ...bash('rm -rf dist'), agent_id: 'sub-1' });
    expect(run([main, payload('PostToolBatch')])).toEqual({ status: 'working', waiting: 0 });
    // The main agent's batch says nothing about a subagent's call, and the other way round.
    expect(run([main, sub, payload('PostToolBatch')])).toEqual({ status: 'needs-you', waiting: 1 });
    expect(run([main, sub, payload('PostToolBatch', { agent_id: 'sub-1' })]).waiting).toBe(1);
    expect(run([main, sub, payload('PostToolBatch', { agent_id: 'sub-2' })]).waiting).toBe(2);
  });

  it("takes off only that agent's call when two agents wait on the same one (#489)", () => {
    const one = payload('PermissionRequest', { ...bash('pnpm test'), agent_id: 'sub-1' });
    const two = payload('PermissionRequest', { ...bash('pnpm test'), agent_id: 'sub-2' });
    const ran = payload('PostToolUse', { ...bash('pnpm test'), agent_id: 'sub-1' });
    expect(run([one, two, ran])).toMatchObject({ status: 'needs-you', waiting: 1 });
    // And answering one card in the app does the same.
    const waiting = nextWaiting(nextWaiting([], one), two);
    expect(withoutCall(waiting, one)).toHaveLength(1);
  });

  it('keeps a question waiting while other calls run, and counts it once', () => {
    const question = { tool_name: ASK_TOOL, tool_input: { questions: ['Which one?'] } };
    const asked = [payload('PreToolUse', question), payload('PermissionRequest', question)];
    expect(run(asked)).toEqual({ status: 'needs-you', waiting: 1 });
    expect(run([...asked, payload('PostToolUse', bash('ls'))]).status).toBe('needs-you');
    expect(run([...asked, payload('PostToolUse', question)])).toEqual({
      status: 'working',
      waiting: 0,
    });
  });

  it('ends with the turn, and a prompt notification alone clears on the next tool event', () => {
    const ask = payload('PermissionRequest', bash('git push'));
    expect(run([ask, payload('Stop')])).toEqual({ status: 'done', waiting: 0 });
    expect(run([ask, payload('UserPromptSubmit')])).toEqual({ status: 'working', waiting: 0 });
    const idle = payload('Notification', { notification_type: 'idle_prompt' });
    expect(run([ask, idle])).toEqual({ status: 'done', waiting: 0 });
    // A question left open a minute is still the user's (#573): it stays needs-you, and its
    // answer's PostToolUse takes the flight back to working, not done.
    const question = { tool_name: ASK_TOOL, tool_input: { questions: [{ question: 'Which?' }] } };
    const asked = [payload('PreToolUse', question), idle];
    expect(run(asked)).toEqual({ status: 'needs-you', waiting: 1 });
    expect(run([...asked, payload('PostToolUse', question)])).toEqual({
      status: 'working',
      waiting: 0,
    });
    // No PermissionRequest was heard (an MCP form, an older Claude Code): nothing is tracked.
    const form = payload('Notification', { notification_type: 'elicitation_dialog' });
    expect(run([form, payload('PostToolUse', bash('ls'))]).status).toBe('working');
    // With one heard, the notification that follows it changes nothing.
    const prompt = payload('Notification', { notification_type: 'permission_prompt' });
    expect(run([ask, prompt, payload('PostToolUse', bash('ls'))]).status).toBe('needs-you');
  });

  it('takes a call off when it is answered in the app, and keeps no more than MAX_WAITING', () => {
    const ask = payload('PermissionRequest', bash('git push'));
    const waiting = nextWaiting(nextWaiting([], ask), payload('PermissionRequest', bash('ls')));
    expect(nextStatus('needs-you', { type: 'answered' }, withoutCall(waiting, ask).length)).toBe(
      'needs-you',
    );
    expect(
      withoutCall(withoutCall(waiting, ask), payload('PermissionRequest', bash('ls'))),
    ).toEqual([]);
    // Nothing changed: the same array, so the registry can tell.
    expect(nextWaiting(waiting, payload('PreToolUse', bash('pwd')))).toBe(waiting);
    expect(withoutCall(waiting, payload('PostToolUse', bash('pwd')))).toBe(waiting);

    let many: readonly WaitingCall[] = [];
    for (let i = 0; i < MAX_WAITING + 10; i++) {
      many = nextWaiting(many, payload('PermissionRequest', bash(`echo ${i}`)));
    }
    expect(many).toHaveLength(MAX_WAITING);
    // A digest, not the input: a Write's whole file is not kept.
    expect(callOf(payload('PermissionRequest', bash('x'.repeat(100_000)))).input).toHaveLength(64);
  });
});

describe('stopped flights', () => {
  it('end as exited, not error, whatever the exit code', () => {
    expect(nextStatus('working', { type: 'exit', exitCode: 1, stopped: true })).toBe('exited');
    expect(nextStatus('working', { type: 'exit', exitCode: 1 })).toBe('error');
  });
});

describe("a subagent's call that outlives the main agent's turn (#681)", () => {
  const payload = (hook_event_name: string, extra: Record<string, unknown> = {}): HookPayload => ({
    hook_event_name,
    ...extra,
  });
  const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });
  const agent = { agent_id: 'bg-1', agent_type: 'general-purpose' };
  const asks = payload('PermissionRequest', { ...bash('rg -n Invoke-SAWsl core'), ...agent });
  const stop = payload('Stop', { background_tasks: RUNNING });
  /** Feed hook events in turn, as the registry does: the calls, the status, then the resting one. */
  function run(events: HookPayload[], from: FlightStatus = 'working') {
    let status = from;
    let waiting: readonly WaitingCall[] = [];
    let resting: FlightStatus | null = null;
    for (const e of events) {
      waiting = nextWaiting(waiting, e);
      const asking = waiting.some((w) => w.tool === ASK_TOOL);
      const event: StatusEvent = { type: 'hook', payload: e };
      const next = nextStatus(status, event, waiting.length, asking, resting);
      if (next !== 'needs-you') waiting = [];
      resting = waiting.length === 0 ? null : nextResting(resting, status, e, waiting.length);
      status = next;
    }
    return { status, waiting: waiting.length, resting };
  }

  it('stays needs-you past the Stop, and goes to background once the call runs', () => {
    expect(run([asks, stop])).toEqual({ status: 'needs-you', waiting: 1, resting: 'background' });
    const ran = payload('PostToolUse', { ...bash('rg -n Invoke-SAWsl core'), ...agent });
    expect(run([asks, stop, ran])).toEqual({ status: 'background', waiting: 0, resting: null });
    // Denied in the tile: its agent's batch ends it.
    expect(run([asks, stop, payload('PostToolBatch', agent)]).status).toBe('background');
  });

  it('goes back to the status the turn ended in: done, scheduled, or idle after an Esc', () => {
    const ran = payload('PostToolUse', { ...bash('rg -n Invoke-SAWsl core'), ...agent });
    expect(run([asks, payload('Stop'), ran]).status).toBe('done');
    expect(run([asks, payload('Stop', { session_crons: [{}] }), ran]).status).toBe('scheduled');
    expect(run([asks, payload('Interrupt', { source: 'user' }), ran]).status).toBe('idle');
    expect(run([asks, payload('StopFailure'), ran]).status).toBe('done');
  });

  it("stays needs-you through a turn the agent's report starts, and works while it runs", () => {
    const turn = payload('UserPromptSubmit');
    expect(run([asks, stop, turn])).toEqual({ status: 'needs-you', waiting: 1, resting: null });
    // That turn still runs when the call is answered: working, not the old turn's background.
    const ran = payload('PostToolUse', { ...bash('rg -n Invoke-SAWsl core'), ...agent });
    expect(run([asks, stop, turn, ran]).status).toBe('working');
  });

  it("drops the main agent's calls at the turn's end and keeps the agent's", () => {
    const main = payload('PermissionRequest', bash('git push'));
    expect(run([main, asks, stop])).toEqual({
      status: 'needs-you',
      waiting: 1,
      resting: 'background',
    });
    // With no agent's call waiting, a turn's end is as before.
    expect(run([main, stop])).toEqual({ status: 'background', waiting: 0, resting: null });
  });

  it("ends when its agent stops or the session ends, and only that agent's calls", () => {
    expect(run([asks, stop, payload('SubagentStop', agent)]).status).toBe('background');
    const other = payload('SubagentStop', { agent_id: 'bg-2' });
    expect(run([asks, stop, other]).status).toBe('needs-you');
    // A SubagentStop that names no agent ends nothing.
    expect(run([asks, stop, payload('SubagentStop')]).status).toBe('needs-you');
    expect(run([asks, stop, payload('SessionEnd')]).waiting).toBe(0);
  });

  it('goes back to rest when the agent asks only after the turn ended, as Claude Code does', () => {
    const ran = payload('PostToolUse', { ...bash('rg -n Invoke-SAWsl core'), ...agent });
    expect(run([stop, asks])).toEqual({ status: 'needs-you', waiting: 1, resting: 'background' });
    expect(run([stop, asks, ran]).status).toBe('background');
    expect(run([stop, asks, payload('PostToolBatch', agent)]).status).toBe('background');
    // A turn begun meanwhile is what it goes back to.
    expect(run([stop, asks, payload('UserPromptSubmit'), ran]).status).toBe('working');
  });

  it('is not ended by the idle reminder once the turn is over', () => {
    const idle = payload('Notification', { notification_type: 'idle_prompt' });
    expect(run([asks, stop, idle]).status).toBe('needs-you');
    // In a running turn the reminder ends a main agent's call as before (an Esc leaves only it).
    expect(run([payload('PermissionRequest', bash('git push')), idle]).status).toBe('done');
  });

  it('reads the agent from the payload, and drops one that is not text', () => {
    expect(HookPayload.parse({ hook_event_name: 'Stop', ...agent })).toMatchObject(agent);
    const odd = HookPayload.parse({ hook_event_name: 'Stop', agent_id: 7, agent_type: {} });
    expect(odd.agent_id).toBeUndefined();
    expect(odd.agent_type).toBeUndefined();
    expect(
      HookPayload.parse({ hook_event_name: 'Stop', agent_type: 'x'.repeat(500) }).agent_type,
    ).toHaveLength(64);
  });
});
