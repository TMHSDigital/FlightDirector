import type { AssistantWorkInfo, FlightInfo, HookPayload } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { ACT_TOOLS } from './assistant-acts.js';
import { ASSISTANT_TOOLS } from './assistant-tools.js';
import { APP_STEPS, AssistantWork, stepText } from './assistant-work.js';

const app = (tool: string) => `mcp__flightdirector__${tool}`;
const names: Record<string, string> = { a: 'api', b: 'web' };
const nameOf = (id: string) => names[id] ?? null;

describe('stepText', () => {
  it('has plain words for every tool of the Assistant', () => {
    const tools = [...ASSISTANT_TOOLS, ...ACT_TOOLS].map((t) => t.name);
    expect(Object.keys(APP_STEPS).sort()).toEqual([...tools].sort());
    for (const tool of tools) expect(stepText(app(tool), {}, nameOf)).toMatch(/^[A-Z][^_]+$/);
  });

  it('names a flight, counts several, and says when it only checks', () => {
    expect(stepText(app('flight_detail'), { flight: 'a' }, nameOf)).toBe('Reading api');
    expect(stepText(app('flight_detail'), { flight: 'gone' }, nameOf)).toBe('Reading a flight');
    expect(stepText(app('prompt_flights'), { flights: ['a', 'b'] }, nameOf)).toBe(
      'Prompting 2 flights',
    );
    expect(stepText(app('close_flights'), { flights: ['b'], preview: true }, nameOf)).toBe(
      'Checking first: closing web',
    );
    expect(stepText(app('issue_detail'), { issue: 12 }, nameOf)).toBe('Reading issue #12');
  });

  it('never shows a prompt, a command, a path, or what was typed', () => {
    const secret = 'hunter2';
    for (const [tool, input] of [
      [app('prompt_flight'), { flight: 'a', text: secret }],
      [app('start_launch'), { flights: [{ folder: secret, prompt: secret }], why: secret }],
      [app('window_type'), { text: secret }],
      [app('clone_repo'), { url: `https://${secret}@example.com/x` }],
      ['Bash', { command: secret, description: secret }],
      ['Read', { file_path: secret }],
      [`mcp__other__${secret}`, {}],
      ['constructor', {}],
    ] as const) {
      expect(stepText(tool, input, nameOf)).not.toContain(secret);
    }
    expect(stepText('constructor', null, nameOf)).toBe('Using a tool');
  });
});

describe('AssistantWork', () => {
  function setup() {
    let now = 1000;
    const me = { id: 'me', role: 'assistant', status: 'idle', exit: null } as FlightInfo;
    let shown: AssistantWorkInfo = {};
    const work = new AssistantWork({
      flights: () => [me, { id: 'a', name: 'api', cwd: 'C:\\x' } as FlightInfo],
      show: (_id, w) => {
        shown = w;
      },
      now: () => now,
    });
    const hook = (event: string, more: Partial<HookPayload> = {}, id = 'me') =>
      work.hook(id, { hook_event_name: event, ...more } as HookPayload);
    return {
      me,
      work,
      hook,
      shown: () => shown,
      at: (t: number) => {
        now = t;
      },
    };
  }

  it('follows each step, with when it began, and says nothing once the turn ended', () => {
    const { me, hook, shown, at } = setup();
    hook('UserPromptSubmit');
    expect(shown()).toEqual({ doing: 'Thinking', since: 1000 });
    me.status = 'working';
    at(2000);
    hook('PreToolUse', { tool_name: app('flight_detail'), tool_input: { flight: 'a' } });
    expect(shown()).toEqual({ doing: 'Reading api', since: 2000 });
    // Another flight's hooks, a subagent's, and a message sent meanwhile leave the line alone.
    at(3000);
    hook('PreToolUse', { tool_name: 'Bash' }, 'a');
    hook('PreToolUse', { tool_name: 'Bash', agent_id: 'sub' });
    hook('UserPromptSubmit');
    expect(shown()).toEqual({ doing: 'Reading api', since: 2000 });
    hook('PostToolBatch');
    expect(shown()).toEqual({ doing: 'Thinking', since: 3000 });
    hook('Stop');
    expect(shown()).toEqual({});
  });

  it('says why a turn ended early, until the next one starts', () => {
    const { me, work, hook, shown } = setup();
    const ends = (more: Partial<HookPayload>) => {
      me.status = 'idle';
      hook('UserPromptSubmit');
      me.status = 'working';
      hook('Interrupt', more);
      return shown().note;
    };
    expect(ends({ source: 'user', reason: 'stop' })).toBe('You stopped it.');
    expect(ends({ source: 'user', reason: 'permission_denied' })).toMatch(/permission/);
    expect(ends({ source: 'system', reason: 'stop' })).toBe('Claude Code stopped it.');
    expect(ends({ source: 'user', reason: 'rewind' })).toBeUndefined();
    me.status = 'idle';
    hook('UserPromptSubmit');
    me.status = 'working';
    work.note('It asked you, and no answer came in time.');
    hook('Stop');
    expect(shown()).toEqual({ note: 'It asked you, and no answer came in time.' });
    me.status = 'idle';
    hook('UserPromptSubmit');
    expect(shown().note).toBeUndefined();
  });
});

describe("the user's Stop (#694)", () => {
  function setup() {
    const me = { id: 'me', role: 'assistant', status: 'idle', exit: null } as FlightInfo;
    let shown: AssistantWorkInfo = {};
    const work = new AssistantWork({
      flights: () => [me],
      show: (_id, w) => {
        shown = w;
      },
      now: () => 1000,
    });
    work.hook('me', { hook_event_name: 'UserPromptSubmit' } as HookPayload);
    me.status = 'working';
    return { work, shown: () => shown };
  }

  it('says what was done by then, and holds back every call until the turn has ended', async () => {
    const { work, shown } = setup();
    for (const tool of ['prompt_flights', 'prompt_flights', 'start_launch', 'rename_flight']) {
      work.did(tool);
    }
    // Lines of its log about something else are no action of the turn.
    work.did('stop');
    const signal = work.stopSignal();
    expect(signal.aborted).toBe(false);
    const ended = await work.stop(async () => {
      expect(signal.aborted).toBe(true);
      expect(work.stopSignal().aborted).toBe(true);
      expect(shown().doing).toBe('Stopping');
      // Its hooks meanwhile do not take the line over.
      work.hook('me', {
        hook_event_name: 'Interrupt',
        source: 'user',
        reason: 'stop',
      } as HookPayload);
      return true;
    });
    expect(ended).toBe(true);
    expect(shown()).toEqual({
      note: 'You stopped it. Done by then: 2 flights prompted, 1 flight started, 1 other action.',
    });
    expect(work.stopSignal().aborted).toBe(false);
  });

  it('goes on showing its work when it did not stop', async () => {
    const { work, shown } = setup();
    expect(await work.stop(async () => false)).toBe(false);
    expect(shown().doing).toBe('Thinking');
    expect(work.stopSignal().aborted).toBe(false);
  });
});
