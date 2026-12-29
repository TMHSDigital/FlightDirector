import { describe, expect, it } from 'vitest';
import { MAX_MEMBER_CAP } from './limits.js';
import {
  asksInBackground,
  ClientMessage,
  CreateFlightRequest,
  CreateMissionRequest,
  claudeArgsError,
  DaemonReady,
  endsOnQuestion,
  FlightId,
  FlightInfo,
  HookPayload,
  HoustonState,
  LayoutsState,
  MAX_BACKGROUND_TASKS,
  MISSION_OVER_PHASES,
  MissionPhase,
  OwnedPath,
  parseMessage,
  RemoveWorktreeRequest,
  ServerMessage,
  SessionId,
  takesPrompt,
} from './protocol.js';

describe('DaemonReady', () => {
  it('requires a valid port and a full-length token', () => {
    const token = 'a'.repeat(64);
    expect(DaemonReady.safeParse({ type: 'ready', port: 51234, token }).success).toBe(true);
    expect(DaemonReady.safeParse({ type: 'ready', port: 0, token }).success).toBe(false);
    expect(DaemonReady.safeParse({ type: 'ready', port: 51234, token: 'short' }).success).toBe(
      false,
    );
  });
});

describe('CreateFlightRequest', () => {
  it('accepts a Windows cwd with spaces and optional args', () => {
    const req = { cwd: 'C:\\Users\\Jane Doe\\My Repo', args: ['--permission-mode', 'auto'] };
    expect(CreateFlightRequest.parse(req)).toEqual(req);
    expect(CreateFlightRequest.parse({ cwd: 'D:\\repo' })).toEqual({ cwd: 'D:\\repo' });
  });

  it('rejects an empty cwd and non-string args', () => {
    expect(CreateFlightRequest.safeParse({ cwd: '' }).success).toBe(false);
    expect(CreateFlightRequest.safeParse({ cwd: 'C:\\x', args: [1] }).success).toBe(false);
  });

  it('rejects args outside the allowlist', () => {
    const args = ['--settings', 'C:\\evil.json'];
    expect(CreateFlightRequest.safeParse({ cwd: 'C:\\x', args }).success).toBe(false);
  });

  it('continues a past conversation, but never one the caller names (#645)', () => {
    const ok = (more: object) => CreateFlightRequest.safeParse({ cwd: 'C:\\x', ...more }).success;
    expect(ok({ conversation: 'pick' })).toBe(true);
    expect(ok({ conversation: 'latest', args: ['--model', 'opus'] })).toBe(true);
    expect(ok({ conversation: '5b0a6f0e-0000-4000-8000-000000000000' })).toBe(false);
    for (const args of [['--resume'], ['--resume', 'abc'], ['--continue'], ['-r', 'abc'], ['-c']]) {
      expect(ok({ args })).toBe(false);
    }
    expect(ok({ conversation: 'pick', prompt: 'Go on' })).toBe(false);
    expect(ok({ conversation: 'latest', worktree: { branch: 'x' } })).toBe(false);
    const constellation = { id: '5b0a6f0e-0000-4000-8000-000000000000', name: 'm' };
    expect(ok({ conversation: 'pick', constellation })).toBe(false);
  });
});

describe('SessionId', () => {
  it('accepts a UUID and refuses a value that could read as a flag', () => {
    expect(SessionId.safeParse('deadbeef-0000-4000-8000-000000000001').success).toBe(true);
    expect(SessionId.safeParse('--------').success).toBe(false);
    expect(SessionId.safeParse('-deadbeef').success).toBe(false);
  });
});

describe('claudeArgsError', () => {
  it('accepts allowlisted flags with values', () => {
    expect(claudeArgsError([])).toBeNull();
    expect(
      claudeArgsError([
        '--permission-mode',
        'auto',
        '--model',
        'opus',
        '--add-dir',
        'C:\\Users\\Jane Doe\\Other Repo',
        '--add-dir',
        'D:\\shared',
      ]),
    ).toBeNull();
  });

  it.each([
    [['--settings', 'C:\\x.json']],
    [['--mcp-config', 'C:\\x.json']],
    [['--plugin-dir', 'C:\\x']],
    [['--dangerously-skip-permissions']],
    [['--resume', 'abc']],
    [['-p', 'hi']],
    [['stray']],
  ])('rejects %j', (args) => {
    expect(claudeArgsError(args)).toMatch(/not allowed/);
  });

  it('takes --chrome as the one flag with no value, once, anywhere', () => {
    expect(claudeArgsError(['--chrome'])).toBeNull();
    expect(claudeArgsError(['--permission-mode', 'plan', '--chrome'])).toBeNull();
    expect(claudeArgsError(['--chrome', '--model', 'opus'])).toBeNull();
    expect(claudeArgsError(['--chrome', '--chrome'])).toMatch(/twice/);
    // It never stands in for another flag's value, and nothing rides in behind it.
    expect(claudeArgsError(['--model', '--chrome'])).toMatch(/needs a value/);
    expect(claudeArgsError(['--chrome', 'true'])).toMatch(/not allowed/);
    expect(claudeArgsError(['--chrome', '--mcp-config', 'x'])).toMatch(/not allowed/);
  });

  it('takes --strict-mcp-config the same way (#777)', () => {
    expect(claudeArgsError(['--strict-mcp-config', '--chrome', '--model', 'opus'])).toBeNull();
    expect(claudeArgsError(['--strict-mcp-config', '--strict-mcp-config'])).toMatch(/twice/);
    expect(claudeArgsError(['--strict-mcp-config', '--mcp-config', 'x'])).toMatch(/not allowed/);
  });

  it('allows only the permission modes the dialogs offer (#172)', () => {
    for (const mode of ['manual', 'acceptEdits', 'auto', 'plan']) {
      expect(claudeArgsError(['--permission-mode', mode])).toBeNull();
    }
    for (const mode of ['bypassPermissions', 'dontAsk', 'BYPASSPERMISSIONS', 'default ']) {
      expect(claudeArgsError(['--permission-mode', mode])).toMatch(/not allowed/);
    }
  });

  it('rejects the --flag=value form', () => {
    expect(claudeArgsError(['--model=opus'])).toMatch(/not allowed/);
  });

  it('rejects a missing value', () => {
    expect(claudeArgsError(['--model'])).toMatch(/needs a value/);
  });

  it('rejects a value that looks like a flag', () => {
    expect(claudeArgsError(['--model', '--settings', 'C:\\x.json'])).toMatch(/needs a value/);
  });

  it('rejects a relative --add-dir path', () => {
    expect(claudeArgsError(['--add-dir', 'other'])).toMatch(/absolute/);
    expect(claudeArgsError(['--add-dir', 'C:other'])).toMatch(/absolute/);
  });

  it('rejects a control character in a value', () => {
    expect(claudeArgsError(['--model', 'opus\r\n--settings x'])).toMatch(/control character/);
    expect(claudeArgsError(['--add-dir', 'C:\\a\0b'])).toMatch(/control character/);
    expect(claudeArgsError(['--permission-mode', 'plan\t'])).toMatch(/control character/);
    expect(claudeArgsError(['--add-dir', 'C:\\Users\\Zoë\\my repo'])).toBeNull();
  });
});

describe('RemoveWorktreeRequest', () => {
  it('takes absolute paths only', () => {
    const ok = { repo: 'C:\\code\\my repo', path: 'D:/.flights/my repo/a', force: true };
    expect(RemoveWorktreeRequest.safeParse(ok).success).toBe(true);
    expect(RemoveWorktreeRequest.safeParse({ ...ok, path: '..\\a' }).success).toBe(false);
    expect(RemoveWorktreeRequest.safeParse({ ...ok, repo: '' }).success).toBe(false);
  });
});

describe('flight list push', () => {
  it('round-trips subscribe-flights and flights', () => {
    expect(ClientMessage.parse({ type: 'subscribe-flights' })).toEqual({
      type: 'subscribe-flights',
    });
    const flights = [
      {
        id: 'a',
        cwd: 'C:\\x',
        args: [],
        pid: 1,
        exit: null,
        status: 'idle' as const,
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
      },
    ];
    expect(ServerMessage.parse({ type: 'flights', flights })).toEqual({ type: 'flights', flights });
  });
});

describe('LayoutsState sectionSizes', () => {
  const withSizes = (sectionSizes: unknown) =>
    LayoutsState.safeParse({ last: null, saved: [], sectionSizes }).success;

  it('takes a height for some of the known sections, or none', () => {
    expect(withSizes({})).toBe(true);
    expect(withSizes({ gitChanges: 200, sidebarSections: 120 })).toBe(true);
  });

  it('refuses a section it does not know and a height out of range', () => {
    expect(withSizes({ somewhere: 200 })).toBe(false);
    expect(withSizes({ gitChanges: 10 })).toBe(false);
    expect(withSizes({ gitChanges: 120.5 })).toBe(false);
    expect(withSizes({ gitChanges: 99999 })).toBe(false);
  });
});

describe('LayoutsState', () => {
  const layout = { grid: {}, panels: {} };

  it('accepts an empty state and named layouts', () => {
    expect(LayoutsState.parse({ last: null, saved: [] })).toEqual({ last: null, saved: [] });
    const state = { last: layout, saved: [{ name: 'Four up', layout }] };
    expect(LayoutsState.parse(state)).toEqual(state);
    expect(LayoutsState.safeParse({ last: null, saved: [], assistantNoted: true }).success).toBe(
      true,
    );
  });

  it('takes the diff view, and refuses other values for it', () => {
    const view = { last: null, saved: [], diffSideBySide: false, diffHideUnchanged: true };
    expect(LayoutsState.parse(view)).toEqual(view);
    expect(LayoutsState.safeParse({ ...view, diffSideBySide: 'inline' }).success).toBe(false);
    expect(LayoutsState.safeParse({ ...view, diffHideUnchanged: 1 }).success).toBe(false);
  });

  it('rejects duplicate or blank names', () => {
    const dup = {
      last: null,
      saved: [
        { name: 'a', layout },
        { name: 'a', layout },
      ],
    };
    expect(LayoutsState.safeParse(dup).success).toBe(false);
    const blank = { last: null, saved: [{ name: '  ', layout }] };
    expect(LayoutsState.safeParse(blank).success).toBe(false);
  });
});

describe('FlightInfo', () => {
  it('allows a null or populated exit', () => {
    const base = {
      id: 'a',
      cwd: 'C:\\x',
      args: [],
      pid: 42,
      status: 'idle' as const,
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
    };
    expect(FlightInfo.safeParse({ ...base, exit: null }).success).toBe(true);
    expect(FlightInfo.safeParse({ ...base, exit: { exitCode: 1 } }).success).toBe(true);
    expect(FlightInfo.safeParse({ ...base, exit: { exitCode: 1.5 } }).success).toBe(false);
    // The Assistant is a flight with a role of its own (docs/SPEC.md, Assistant).
    expect(FlightInfo.safeParse({ ...base, exit: null, role: 'assistant' }).success).toBe(true);
    expect(FlightInfo.safeParse({ ...base, exit: null, role: 'boss' }).success).toBe(false);
  });
});

describe('ClientMessage', () => {
  it('parses each client message type', () => {
    const msgs = [
      { type: 'attach', flightId: 'f1' },
      { type: 'detach', flightId: 'f1' },
      { type: 'input', flightId: 'f1', data: 'hello\r' },
      { type: 'resize', flightId: 'f1', cols: 120, rows: 40 },
    ];
    for (const m of msgs) expect(ClientMessage.parse(m)).toEqual(m);
  });

  it('rejects unknown types, bad sizes, and oversized input', () => {
    expect(ClientMessage.safeParse({ type: 'spawn', flightId: 'f1' }).success).toBe(false);
    expect(
      ClientMessage.safeParse({ type: 'resize', flightId: 'f1', cols: 0, rows: 10 }).success,
    ).toBe(false);
    expect(
      ClientMessage.safeParse({ type: 'input', flightId: 'f1', data: 'x'.repeat(65537) }).success,
    ).toBe(false);
  });
});

describe('ServerMessage', () => {
  it('parses snapshot, output, exited, and error', () => {
    const msgs = [
      { type: 'snapshot', flightId: 'f1', data: '\x1b[1mhi', cols: 80, rows: 24 },
      { type: 'output', flightId: 'f1', data: 'abc' },
      { type: 'exited', flightId: 'f1', exit: { exitCode: 0 } },
      { type: 'error', message: 'nope' },
    ];
    for (const m of msgs) expect(ServerMessage.parse(m)).toEqual(m);
  });
});

describe('parseMessage', () => {
  it('returns null for invalid JSON or schema failures', () => {
    expect(parseMessage(ClientMessage, '{not json')).toBeNull();
    expect(parseMessage(ClientMessage, '{"type":"attach"}')).toBeNull();
    expect(parseMessage(ClientMessage, '{"type":"attach","flightId":"f1"}')).toEqual({
      type: 'attach',
      flightId: 'f1',
    });
  });
});

describe('HookPayload display fields', () => {
  it('drops a display field that is not text, and keeps the event', () => {
    const stop = HookPayload.safeParse({
      hook_event_name: 'Stop',
      session_id: 42,
      last_assistant_message: [{ type: 'text', text: 'Done.' }],
    });
    expect(stop.success).toBe(true);
    expect(stop.data?.hook_event_name).toBe('Stop');
    expect(stop.data?.last_assistant_message).toBeUndefined();
    expect(stop.data?.session_id).toBeUndefined();

    const notice = HookPayload.safeParse({
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      message: { text: 'Allow Bash?' },
    });
    expect(notice.data?.notification_type).toBe('permission_prompt');
    expect(notice.data?.message).toBeUndefined();
  });

  it('keeps a running subagent past five shells, so the flight still takes no prompt (#574)', () => {
    const shell = (n: number) => ({ type: 'shell', status: 'running', command: `loop ${n}` });
    const stop = (tasks: unknown[]) =>
      HookPayload.parse({ hook_event_name: 'Stop', background_tasks: tasks }).background_tasks ??
      [];
    const shells = [1, 2, 3, 4, 5].map(shell);
    const withAgent = stop([
      ...shells,
      { type: 'subagent', status: 'running', description: 'Review' },
    ]);
    expect(withAgent).toHaveLength(MAX_BACKGROUND_TASKS);
    expect(withAgent[0]).toEqual({ type: 'subagent', description: 'Review' });
    expect(takesPrompt({ status: 'background', background: withAgent })).toBe(false);
    const onlyShells = stop([...shells, shell(6), { type: 'shell', status: 'done' }]);
    expect(onlyShells.map((t) => t.description)).toEqual([
      'loop 1',
      'loop 2',
      'loop 3',
      'loop 4',
      'loop 5',
    ]);
    expect(takesPrompt({ status: 'background', background: onlyShells })).toBe(true);
  });

  it('tells a last message that ends on a question, and a background flight that asked (#571)', () => {
    expect(endsOnQuestion('Done.\n\nShould I also update the docs?')).toBe(true);
    expect(endsOnQuestion('Want me to push it?**\n  \n')).toBe(true);
    expect(endsOnQuestion('Which one ("a" or "b")?)')).toBe(true);
    expect(endsOnQuestion('Is it fixed? Yes.\nAll tests pass.')).toBe(false);
    expect(endsOnQuestion('')).toBe(false);
    const f = { exit: null, status: 'background' as const, asked: true as const };
    expect(asksInBackground(f)).toBe(true);
    expect(asksInBackground({ ...f, asked: undefined })).toBe(false);
    expect(asksInBackground({ ...f, status: 'done' })).toBe(false);
    expect(asksInBackground({ ...f, exit: { exitCode: 0 } })).toBe(false);
  });

  it('cuts an overlong event name instead of refusing the hook', () => {
    const parsed = HookPayload.safeParse({ hook_event_name: 'E'.repeat(200), session_id: 'abc' });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.hook_event_name).toHaveLength(64);
    expect(parsed.data?.session_id).toBe('abc');
  });

  it('still refuses a hook with no event name, or one that is not text', () => {
    expect(HookPayload.safeParse({ session_id: 'abc' }).success).toBe(false);
    expect(HookPayload.safeParse({ hook_event_name: 7 }).success).toBe(false);
    expect(HookPayload.safeParse({ hook_event_name: 'Stop', tool_name: 7 }).success).toBe(false);
  });
});

describe('HookPayload tool_input', () => {
  it('keeps an edit tool file path and drops a malformed tool_input without failing', () => {
    const ok = HookPayload.parse({
      hook_event_name: 'PostToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: 'C:/a b/x.ts', old_string: 'x' },
    });
    expect(ok.tool_input?.file_path).toBe('C:/a b/x.ts');
    for (const tool_input of ['text', 42, { file_path: 7 }, { file_path: 'x'.repeat(2000) }]) {
      const parsed = HookPayload.safeParse({ hook_event_name: 'PostToolUse', tool_input });
      expect(parsed.success).toBe(true);
      expect(parsed.data?.tool_input).toBeUndefined();
    }
  });
});

describe('HoustonState', () => {
  it('carries the news of a plan with a full crew of long names', () => {
    // The key the board sends: the mission id, then every plan member's name.
    const names = Array.from({ length: MAX_MEMBER_CAP }, (_, i) => `${i}`.padEnd(80, 'n'));
    const state = HoustonState.safeParse({
      blocked: [],
      crashed: [],
      done: [],
      active: 1,
      missions: [
        {
          key: `3f2b8c1e-6d4a-4b7e-9a51-0c2d3e4f5a6b:plan:${names.join(',')}`,
          directorId: 'd1',
          title: 'Refunds: a plan is ready',
          body: 'The Flight Director proposed a crew.',
        },
      ],
    });
    expect(state.success).toBe(true);
  });
});

describe('ids and paths checked at the boundary', () => {
  it('takes a flight id of plain characters only', () => {
    expect(FlightId.safeParse('5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b').success).toBe(true);
    expect(FlightId.safeParse('a/b').success).toBe(false);
    expect(FlightId.safeParse('..').success).toBe(false);
    expect(FlightId.safeParse('a b').success).toBe(false);
  });

  it('takes only an absolute folder for a flight or a mission', () => {
    expect(CreateFlightRequest.safeParse({ cwd: 'my repo' }).success).toBe(false);
    expect(CreateFlightRequest.safeParse({ cwd: '' }).success).toBe(false);
    expect(CreateMissionRequest.safeParse({ repo: 'shop', goal: 'Add refunds.' }).success).toBe(
      false,
    );
    expect(
      CreateMissionRequest.safeParse({ repo: 'D:/my repos/shop', goal: 'Add refunds.' }).success,
    ).toBe(true);
  });

  it('refuses an owned path that names nothing', () => {
    expect(OwnedPath.safeParse('.').success).toBe(false);
    expect(OwnedPath.safeParse('./').success).toBe(false);
    expect(OwnedPath.safeParse('./src').success).toBe(true);
    expect(OwnedPath.safeParse('src/**').success).toBe(true);
  });
});

describe('MISSION_OVER_PHASES', () => {
  it('names every phase as over or not, and a new phase must be placed (#632)', () => {
    const over = Object.fromEntries(
      MissionPhase.options.map((p) => [p, MISSION_OVER_PHASES.includes(p)]),
    );
    expect(over).toEqual({
      planning: false,
      approval: false,
      working: false,
      integrating: false,
      landed: true,
      stopped: true,
      abandoned: true,
    });
  });
});
