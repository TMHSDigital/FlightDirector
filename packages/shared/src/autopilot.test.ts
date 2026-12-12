import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_QUICK_ACTIONS,
  type QuickAction,
  quickActionByKey,
  repeatRefusal,
} from './assistant.js';
import { MISSION_TEMPLATES } from './mission.js';
import {
  CreateFlightRequest,
  FlightRecord,
  issueFromBranch,
  RepeatState,
  ServerMessage,
} from './protocol.js';
import {
  AssistantRepeat,
  MAX_QUICK_ACTION_PROMPT,
  QUICK_ACTION_GROUPS,
  Settings,
} from './settings.js';

describe("a flight's issue", () => {
  it('is read from an issue branch, as Launch names them', () => {
    expect(issueFromBranch('issue-12')).toBe(12);
    expect(issueFromBranch('feat/issue-3')).toBe(3);
    expect(issueFromBranch('issue-x')).toBeNull();
    expect(issueFromBranch('my-issue-4-fix')).toBeNull();
    expect(issueFromBranch('issue-0')).toBeNull();
    expect(issueFromBranch(undefined)).toBeNull();
  });

  it('is a positive number on a start and a saved flight', () => {
    expect(CreateFlightRequest.safeParse({ cwd: 'C:\\a', issue: 5 }).success).toBe(true);
    expect(CreateFlightRequest.safeParse({ cwd: 'C:\\a', issue: 0 }).success).toBe(false);
    expect(CreateFlightRequest.safeParse({ cwd: 'C:\\a', issue: 1.5 }).success).toBe(false);
    const record = {
      id: 'f1',
      cwd: 'C:\\a',
      args: [],
      sessionId: 'deadbeef-0000-4000-8000-000000000001',
      savedAt: 1,
      issue: 9,
    };
    expect(FlightRecord.parse(record).issue).toBe(9);
  });
});

describe('a repeating quick action', () => {
  it('repeats every 10 to 1440 minutes, with a repo when it needs one', () => {
    expect(AssistantRepeat.safeParse({ action: 'whats-next', minutes: 15 }).success).toBe(true);
    expect(
      AssistantRepeat.safeParse({ action: 'issues-next', minutes: 30, repo: 'D:\\api' }).success,
    ).toBe(true);
    for (const bad of [
      { action: 'whats-next', minutes: 9 },
      { action: 'whats-next', minutes: 1441 },
      { action: 'whats-next', minutes: 15.5 },
      { action: '', minutes: 15 },
      { action: 'issues-next', minutes: 15, repo: 'relative\\api' },
    ]) {
      expect([bad, AssistantRepeat.safeParse(bad).success]).toEqual([bad, false]);
    }
    expect(
      Settings.safeParse({ assistant: { repeat: { action: 'whats-next', minutes: 15 } } }).success,
    ).toBe(true);
  });

  it('is pushed to the windows with whether it is paused, waiting on the user, and when next', () => {
    const state = {
      repeat: { action: 'whats-next', minutes: 15 },
      pending: null,
      paused: 'usage limit',
      nextAt: 2,
      lastAt: 1,
    };
    expect(RepeatState.parse(state)).toEqual(state);
    expect(ServerMessage.safeParse({ type: 'assistant-repeat', state }).success).toBe(true);
  });

  it('cannot be a {flight} action, one the user finishes, or a {repo} one without a repo', () => {
    const plain = { id: 'whats-next', name: "What's next?", prompt: 'Check.' };
    const repo = { id: 'issues-next', name: 'Next issue', prompt: 'In {repo}, work one.' };
    expect(repeatRefusal(plain, undefined)).toBeNull();
    expect(repeatRefusal(repo, 'D:\\api')).toBeNull();
    expect(repeatRefusal(repo, undefined)).toMatch(/repo/);
    expect(repeatRefusal({ name: 'x', prompt: 'Look at {flight}' }, 'D:\\api')).toMatch(/flight/);
    expect(repeatRefusal({ name: 'x', prompt: 'Plan a mission for ...' }, undefined)).toMatch(
      /finish/,
    );
  });

  it('finds its action by a built-in id or the name of one of the user own, never a hidden one', () => {
    const settings: Settings = {
      assistant: {
        quickActions: [{ name: 'Standup', prompt: 'Write it.', group: 'Yours' }],
        hiddenQuickActions: ['tidy'],
      },
    };
    expect(quickActionByKey(settings, 'needs-me')?.name).toBe('What needs me?');
    expect(quickActionByKey(settings, 'Standup')?.prompt).toBe('Write it.');
    expect(quickActionByKey(settings, 'tidy')).toBeNull();
    expect(quickActionByKey(settings, 'nothing')).toBeNull();
  });
});

describe('the built-in quick actions', () => {
  it('each has its own id and a group, and the ones from before keep their ids', () => {
    const ids = ASSISTANT_QUICK_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['needs-me', 'today', 'issue', 'mission', 'tidy', 'tests']) {
      expect(ids).toContain(id);
    }
    for (const a of ASSISTANT_QUICK_ACTIONS) {
      expect([a.id, QUICK_ACTION_GROUPS.includes(a.group)]).toEqual([a.id, true]);
      expect([a.id, a.group === 'Yours']).toEqual([a.id, false]);
      expect([a.id, a.prompt.length <= MAX_QUICK_ACTION_PROMPT]).toEqual([a.id, true]);
      expect([a.id, /\u2014/.test(a.prompt)]).toEqual([a.id, false]);
    }
    for (const group of ['Board', 'Wrap up', 'Issues', 'Missions', 'Upkeep']) {
      expect(ASSISTANT_QUICK_ACTIONS.some((a) => a.group === group)).toBe(true);
    }
  });

  it("What's next? reads what changed, groups its questions, and asks about every idle flight", () => {
    const next = ASSISTANT_QUICK_ACTIONS.find((a) => a.id === 'whats-next');
    expect(next?.group).toBe('Board');
    for (const words of [
      'changes_since',
      'set_followup',
      'Leave it',
      'Ask me later',
      'AskUserQuestion',
      'at most 4',
      'prompt_flights',
    ]) {
      expect([words, next?.prompt.includes(words)]).toEqual([words, true]);
    }
    // It can repeat: no flight of the user's, nothing left to finish, no repo to fill.
    expect(repeatRefusal(next as QuickAction, undefined)).toBeNull();
  });

  it('works issues in a repo, through flights, never two on one issue', () => {
    const issues = ASSISTANT_QUICK_ACTIONS.filter((a) => a.group === 'Issues');
    expect(issues.map((a) => a.id)).toEqual(
      expect.arrayContaining(['issues-triage', 'issues-next', 'issues-file', 'issues-close']),
    );
    for (const id of ['issues-triage', 'issues-next', 'issues-close']) {
      const a = issues.find((x) => x.id === id) as QuickAction;
      expect([id, a.prompt.includes('{repo}')]).toEqual([id, true]);
      expect([id, repeatRefusal(a, String.raw`D:\api`)]).toEqual([id, null]);
    }
    const next = issues.find((x) => x.id === 'issues-next');
    expect(next?.prompt).toMatch(/issue-<n>/);
  });
});

describe('the built-in mission templates', () => {
  it('adds triage, bugs, security, performance, dependencies, and refactoring to the six', () => {
    const ids = MISSION_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual([
      'audit',
      'issues',
      'feature',
      'tests',
      'public',
      'docs',
      'triage',
      'bugs',
      'security',
      'performance',
      'dependencies',
      'refactor',
    ]);
    for (const t of MISSION_TEMPLATES) expect([t.id, /\u2014/.test(t.goal)]).toEqual([t.id, false]);
  });
});
