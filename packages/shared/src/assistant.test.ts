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

  it('gives every built-in action the same footing (#515)', () => {
    const prompt = (id: string) => ASSISTANT_QUICK_ACTIONS.find((a) => a.id === id)?.prompt ?? '';
    // Read-only reports, and starts the user finishes typing themselves, ask nothing first.
    const noQuestion = new Set(['today', 'mission-report', 'mission', 'issue']);
    for (const a of ASSISTANT_QUICK_ACTIONS) {
      if (!noQuestion.has(a.id)) expect(a.prompt, a.id).toMatch(/AskUserQuestion/);
    }
    for (const id of ['today', 'mission-report']) expect(prompt(id), id).toMatch(/Change nothing/);
    // Each names what it reads with.
    for (const a of ASSISTANT_QUICK_ACTIONS) {
      if (a.id === 'mission' || a.id === 'issue') continue;
      expect(a.prompt, a.id).toMatch(
        /app_status|changes_since|flight_detail|list_issues|issue_detail|mission_detail|list_cards|one flight there/,
      );
    }
    // Those that reach many flights say whether a mission's own are in.
    for (const id of ['tests', 'tidy', 'wrap-up', 'today']) {
      expect(prompt(id), id).toMatch(/mission's flights/);
    }
    // Several issues at once: within the running limit, never two on the same files.
    expect(prompt('issues-parallel')).toMatch(/no more than brings the running flights to 12/);
    expect(prompt('issues-parallel')).toMatch(/unlikely to touch the same files/);
    // A start the user finishes still ends with ..., and says what to do when left unfinished.
    for (const id of ['mission', 'issue', 'issues-parallel']) {
      expect(prompt(id), id).toMatch(/\.\.\.$/);
    }
    for (const id of ['mission', 'issue']) expect(prompt(id), id).toMatch(/ask me/);
    // Only these fire on a repeat only when something changed: no others by accident.
    expect(
      ASSISTANT_QUICK_ACTIONS.filter((a) => /changes_since/.test(a.prompt)).map((a) => a.id),
    ).toEqual(['whats-next', 'issues-file']);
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
