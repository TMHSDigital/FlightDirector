// @vitest-environment jsdom
import type { FlightInfo, MissionInfo } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canForgetMission, MissionForget } from './MissionForget';
import { type MissionActions, MissionPanel } from './MissionPanel';
import { useBoard } from './store';
import { click, find, press, render } from './testDom';

const ID = '11111111-1111-4111-8111-111111111111';

const mission = (over: Partial<MissionInfo> = {}): MissionInfo => ({
  id: ID,
  name: 'Checkout',
  goal: 'Add refunds',
  repo: 'C:\\Users\\Jane Doe\\work\\shop',
  base: 'main',
  directorId: null,
  cap: 4,
  phase: 'abandoned',
  plan: null,
  approved: true,
  started: [],
  owners: [],
  permissions: [],
  createdAt: 0,
  landedAt: null,
  ...over,
});

const flight = (id: string, over: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: `C:\\Users\\Jane Doe\\work\\${id}`,
  args: [],
  pid: 1,
  exit: null,
  status: 'working',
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
  constellation: { id: ID, name: 'Checkout' },
  ...over,
});

const button = (text: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('button')].find(
    (b) => b.textContent === text,
  );
  if (!found) throw new Error(`no ${text} button`);
  return found;
};

/** Let the forget's promise settle, and React render what follows it. */
const settle = () => act(async () => {});

afterEach(() => useBoard.setState({ missions: [], flights: [], missionsKnown: false }));

describe('Remove from history (#444)', () => {
  it('asks first, saying the log is deleted and it cannot be undone, then removes', async () => {
    const onForget = vi.fn(async (_id: string) => {});
    const onRemoved = vi.fn();
    render(<MissionForget mission={mission()} onForget={onForget} onRemoved={onRemoved} />);
    click(button('Remove from history...'));
    const dialog = find('[role="alertdialog"]');
    expect(dialog.getAttribute('aria-label')).toBe('Remove the mission Checkout from history');
    expect(dialog.textContent).toContain('Its record and its log are deleted.');
    expect(dialog.textContent).toContain('This cannot be undone.');
    // Cancel has focus, so Enter does not remove by accident.
    expect(document.activeElement).toBe(button('Cancel'));
    expect(onForget).not.toHaveBeenCalled();

    click(button('Remove from history'));
    await settle();
    expect(onForget).toHaveBeenCalledWith(ID);
    expect(onRemoved).toHaveBeenCalledOnce();
  });

  it('removes nothing on Cancel or Esc, and gives focus back', () => {
    const onForget = vi.fn(async (_id: string) => {});
    render(<MissionForget mission={mission()} onForget={onForget} />);
    click(button('Remove from history...'));
    click(button('Cancel'));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();

    click(button('Remove from history...'));
    press(find('[role="alertdialog"]'), 'Escape');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onForget).not.toHaveBeenCalled();
  });

  it('says why when the daemon refuses, and keeps the view', async () => {
    const onRemoved = vi.fn();
    const onForget = vi.fn(async () => {
      throw new Error('A flight of this mission is still running. Stop it first.');
    });
    render(<MissionForget mission={mission()} onForget={onForget} onRemoved={onRemoved} />);
    click(button('Remove from history...'));
    click(button('Remove from history'));
    await settle();
    expect(find('.mission-forget .error').textContent).toBe(
      'Could not remove the mission: A flight of this mission is still running. Stop it first.',
    );
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it('is offered only for a mission that has ended with nothing of it running', () => {
    const ended = { exit: { exitCode: 0 }, status: 'exited' as const };
    expect(canForgetMission(mission(), [])).toBe(true);
    expect(canForgetMission(mission({ phase: 'landed' }), [flight('d', ended)])).toBe(true);
    expect(canForgetMission(mission({ phase: 'stopped' }), [])).toBe(true);
    expect(canForgetMission(mission({ phase: 'working' }), [])).toBe(false);
    expect(canForgetMission(mission({ phase: 'landed' }), [flight('d')])).toBe(false);
  });

  it('shows in a past mission’s view, and not without the action (the phone)', () => {
    useBoard.setState({ missions: [mission()], flights: [], missionsKnown: true });
    const actions = {
      loadLog: async () => {},
      forget: async () => {},
    } as unknown as MissionActions;
    const { rerender } = render(<MissionPanel missionId={ID} actions={actions} />);
    expect(button('Remove from history...')).toBeDefined();
    const { forget: _left, ...phone } = actions;
    rerender(<MissionPanel missionId={ID} actions={phone as MissionActions} />);
    expect(() => button('Remove from history...')).toThrow();
  });

  it('is not in the view of a mission still running', () => {
    useBoard.setState({
      missions: [mission({ phase: 'working', directorId: 'd' })],
      flights: [flight('d', { role: 'director' })],
      missionsKnown: true,
    });
    const actions = {
      loadLog: async () => {},
      forget: async () => {},
    } as unknown as MissionActions;
    render(<MissionPanel missionId={ID} actions={actions} />);
    expect(() => button('Remove from history...')).toThrow();
  });
});

describe('the recorded check in the mission view (#510)', () => {
  const actions: MissionActions = {
    loadLog: async () => {},
    approvePlan: async () => {},
    changePlan: async () => {},
    answerPermission: async () => {},
    showFlight: () => {},
    abandon: async () => {},
    resumeFlight: () => {},
  };
  const sha = 'c0ffee1234567890c0ffee1234567890c0ffee12';

  it('shows that a check is required, and the last one: short sha, time, and summary', () => {
    useBoard.setState({
      missionsKnown: true,
      missions: [mission({ phase: 'integrating', requireCheck: true })],
    });
    const { rerender } = render(<MissionPanel missionId={ID} actions={actions} />);
    expect(find('.mission-check').textContent).toBe(
      'A recorded check is required before landing. None recorded yet.',
    );
    act(() =>
      useBoard.setState({
        missions: [
          mission({
            phase: 'integrating',
            requireCheck: true,
            check: { commit: sha, summary: 'pnpm test: 120 passed.', at: Date.now() },
          }),
        ],
      }),
    );
    rerender(<MissionPanel missionId={ID} actions={actions} />);
    const line = find('.mission-check');
    expect(line.textContent).toMatch(
      /^A recorded check is required before landing\. Last check: c0ffee1, .+: pnpm test: 120 passed\.$/,
    );
    expect(find('code', line).getAttribute('title')).toBe(sha);
  });

  it('shows nothing about checks for a mission that neither requires nor has one', () => {
    useBoard.setState({ missionsKnown: true, missions: [mission({ phase: 'integrating' })] });
    render(<MissionPanel missionId={ID} actions={actions} />);
    expect(document.querySelector('.mission-check')).toBeNull();
  });
});
