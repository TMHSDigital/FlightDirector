import { describe, expect, it } from 'vitest';
import { nextActivity, turnEnded } from './activity.js';

describe('nextActivity', () => {
  it('starts a turn and counts it when Claude takes a prompt', () => {
    expect(nextActivity({}, { hook_event_name: 'UserPromptSubmit' }, 'working', 1000)).toEqual({
      turnSince: 1000,
      turns: 1,
    });
    // The next turn starts with no tool.
    expect(
      nextActivity(
        { turnSince: 1000, tool: 'Bash', turns: 4 },
        { hook_event_name: 'UserPromptSubmit' },
        'working',
        9000,
      ),
    ).toEqual({ turnSince: 9000, turns: 5, workedMs: 8000, lastTurnMs: 8000 });
  });

  it('names the tool Claude last started, and keeps it until the next one', () => {
    const turn = { turnSince: 1000, turns: 1 };
    const bash = nextActivity(
      turn,
      { hook_event_name: 'PreToolUse', tool_name: 'Bash' },
      'working',
      2000,
    );
    expect(bash).toEqual({ ...turn, tool: 'Bash' });
    expect(
      nextActivity(bash, { hook_event_name: 'PostToolUse', tool_name: 'Bash' }, 'working', 3000),
    ).toBe(bash);
    expect(
      nextActivity(bash, { hook_event_name: 'PreToolUse', tool_name: 'Edit' }, 'working', 4000),
    ).toEqual({ ...turn, tool: 'Edit' });
    // A call with no name changes nothing.
    expect(nextActivity(bash, { hook_event_name: 'PreToolUse' }, 'working', 4000)).toBe(bash);
  });

  it('keeps the turn while the flight waits for the user', () => {
    const asking = { turnSince: 1000, tool: 'Bash', turns: 2 };
    expect(nextActivity(asking, { hook_event_name: 'PermissionRequest' }, 'needs-you', 5000)).toBe(
      asking,
    );
  });

  it('ends the turn with whatever ends it, keeping the count', () => {
    const turn = { turnSince: 1000, tool: 'Bash', turns: 2 };
    const ended = { turns: 2, workedMs: 4000, lastTurnMs: 4000 };
    expect(nextActivity(turn, { hook_event_name: 'Stop' }, 'done', 5000)).toEqual(ended);
    expect(
      nextActivity(
        turn,
        { hook_event_name: 'Notification', notification_type: 'idle_prompt' },
        'done',
        5000,
      ),
    ).toEqual(ended);
    // A tool call that arrives after the turn (a subagent still running) names nothing.
    expect(
      nextActivity(
        { turns: 2 },
        { hook_event_name: 'PreToolUse', tool_name: 'Read' },
        'done',
        6000,
      ),
    ).toEqual({ turns: 2 });
  });
});

describe('turnEnded', () => {
  it('keeps the count of turns and adds the running one to the time they took (#507)', () => {
    expect(
      turnEnded({ turnSince: 1000, tool: 'Bash', turns: 3, workedMs: 500, lastTurnMs: 500 }, 4000),
    ).toEqual({ turns: 3, workedMs: 3500, lastTurnMs: 3000 });
    expect(turnEnded({ turns: 3, workedMs: 500, lastTurnMs: 500 }, 9000)).toEqual({
      turns: 3,
      workedMs: 500,
      lastTurnMs: 500,
    });
    expect(turnEnded({}, 9000)).toEqual({});
  });
});
