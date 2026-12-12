import { describe, expect, it } from 'vitest';
import { ASSISTANT_QUICK_ACTIONS, fillQuickAction, quickActions } from './assistant.js';
import { AssistantAnswer, AssistantAsk, ServerMessage } from './protocol.js';
import { Settings } from './settings.js';

describe('quick actions', () => {
  it('starts with the built-in ones in their groups, each with its own id', () => {
    expect(ASSISTANT_QUICK_ACTIONS.map((a) => a.id)).toEqual([
      'whats-next',
      'needs-me',
      'today',
      'unstick',
      'tests',
      'tidy',
      'wrap-up',
      'issues-triage',
      'issues-next',
      'issues-parallel',
      'issues-file',
      'issues-close',
      'mission',
      'mission-issues',
      'mission-report',
      'issue',
      'health',
    ]);
    expect(quickActions({})).toEqual(ASSISTANT_QUICK_ACTIONS);
  });

  it("shows the user's own first and leaves out the built-in ones they hid", () => {
    const mine = { name: 'Standup', prompt: 'Write my standup.' };
    const shown = quickActions({
      assistant: { quickActions: [mine], hiddenQuickActions: ['tidy', 'tests', 'gone'] },
    });
    expect(shown[0]).toEqual(mine);
    expect(shown.map((a) => a.id)).not.toContain('tidy');
    expect(shown.map((a) => a.id)).not.toContain('tests');
    expect(shown).toHaveLength(ASSISTANT_QUICK_ACTIONS.length - 1);
  });

  it('fills placeholders, and leaves a prompt that ends with ... for the user to finish', () => {
    expect(fillQuickAction('What needs me?', {})).toEqual({ text: 'What needs me?', send: true });
    expect(fillQuickAction('In {repo}, start on issue ...', { repo: 'C:\\work\\shop' })).toEqual({
      text: 'In C:\\work\\shop, start on issue ',
      send: false,
    });
    expect(fillQuickAction('Stop {flight} and {flight}', { flight: ' api\nv2 ' })).toEqual({
      text: 'Stop api v2 and api v2',
      send: true,
    });
    // Nothing to put in: the action cannot run.
    expect(fillQuickAction('In {repo}, look', {})).toBeNull();
    expect(fillQuickAction('Stop {flight}', { flight: '  ', repo: 'C:\\x' })).toBeNull();
  });

  it('keeps its settings within their caps', () => {
    const ok = { assistant: { permissionMode: 'plan', model: 'opus', quickActions: [] } };
    expect(Settings.safeParse(ok).success).toBe(true);
    for (const bad of [
      { permissionMode: 'bypassPermissions' },
      { model: '' },
      { quickActions: [{ name: '', prompt: 'x' }] },
      { quickActions: [{ name: 'x'.repeat(41), prompt: 'x' }] },
      { quickActions: Array.from({ length: 31 }, () => ({ name: 'a', prompt: 'b' })) },
    ]) {
      expect([bad, Settings.safeParse({ assistant: bad }).success]).toEqual([bad, false]);
    }
  });
});

describe('Assistant asks', () => {
  it('is a card with what and why, answered with allow or not', () => {
    const ask = { id: 'a1', what: 'Close the flight api', why: 'It finished.', askedAt: 1 };
    expect(AssistantAsk.safeParse(ask).success).toBe(true);
    expect(AssistantAsk.safeParse({ ...ask, what: 'x'.repeat(301) }).success).toBe(false);
    expect(ServerMessage.safeParse({ type: 'assistant-asks', asks: [ask] }).success).toBe(true);
    expect(AssistantAnswer.safeParse({ allow: true }).success).toBe(true);
    expect(AssistantAnswer.safeParse({ allow: 'yes' }).success).toBe(false);
    expect(AssistantAnswer.safeParse({}).success).toBe(false);
  });
});
