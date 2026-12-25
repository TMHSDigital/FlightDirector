// @vitest-environment jsdom
import type { FlightInfo, QuestionCard } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SidebarPermissions } from './FlightListSidebar';
import { useBoard } from './store';
import { click, render } from './testDom';
import { traceUi } from './uiTrace';

vi.mock('./uiTrace', () => ({ traceUi: vi.fn() }));

const flight = (over: Partial<FlightInfo> = {}): FlightInfo => ({
  id: 'f1',
  cwd: 'C:\\work\\shop',
  args: [],
  pid: 1,
  exit: null,
  status: 'needs-you',
  statusSince: 100,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: 'Claude is asking you a question',
  name: 'Shop',
  color: '#9aa3ad',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  ...over,
});

const question: QuestionCard = {
  id: 'q1',
  flightId: 'f1',
  member: 'Shop',
  questions: [
    {
      question: 'Ship it?',
      header: 'Ship',
      multiSelect: false,
      options: [
        { label: 'Yes', description: '' },
        { label: 'No', description: '' },
      ],
    },
  ],
  askedAt: 200,
};

function show() {
  const onShow = vi.fn();
  const onDismiss = vi.fn();
  const view = render(
    <SidebarPermissions
      cards={[]}
      inTile={[]}
      onAnswer={async () => {}}
      onAnswerQuestion={async () => {}}
      onShow={onShow}
      onDismiss={onDismiss}
    />,
  );
  return { ...view, onShow, onDismiss };
}

describe('SidebarPermissions', () => {
  afterEach(() => useBoard.setState({ flights: [], questions: [], expiredQuestions: [] }));

  it('says a timed-out question still waits in its tile, and goes to it (#665)', () => {
    useBoard.setState({ flights: [flight()], questions: [], expiredQuestions: [question] });
    const { host, onShow } = show();
    expect(host.textContent).toContain('Waiting on you 1');
    expect(host.textContent).toContain(
      'Shop still asks you a question: “Ship it?”. Its card timed out, so answer in its tile.',
    );
    const go = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Go to tile');
    if (!go) throw new Error('no Go to tile');
    click(go);
    expect(onShow).toHaveBeenCalledWith('f1');
  });

  it('tells the trace when a question card comes and goes under Waiting on you (#680)', () => {
    vi.mocked(traceUi).mockClear();
    useBoard.setState({ flights: [flight()], questions: [question], expiredQuestions: [] });
    const { rerender } = render(
      <SidebarPermissions
        cards={[]}
        inTile={[]}
        onAnswer={async () => {}}
        onAnswerQuestion={async () => {}}
        onShow={() => {}}
        onDismiss={() => {}}
      />,
    );
    act(() => useBoard.setState({ questions: [] }));
    rerender(
      <SidebarPermissions
        cards={[]}
        inTile={[]}
        onAnswer={async () => {}}
        onAnswerQuestion={async () => {}}
        onShow={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(vi.mocked(traceUi).mock.calls.map(([c, e, id]) => [c, e, id])).toEqual([
      ['cards', 'question card shown', { cardId: 'q1', flightId: 'f1' }],
      ['cards', 'question card removed', { cardId: 'q1' }],
    ]);
  });

  it('says which call was not run, for which flight, until it is read (#705)', () => {
    const lapsed = { tool: 'Bash', summary: 'rm -rf "$DIR"/*', at: 5 };
    useBoard.setState({ flights: [flight({ status: 'working', lapsed })] });
    const { host, onShow, onDismiss } = show();
    expect(host.textContent).toContain('Not run 1');
    expect(host.textContent).not.toContain('Waiting on you');
    expect(host.textContent).toContain(
      'Nobody answered Shop within two minutes, so Claude Code went on without running this:rm -rf "$DIR"/*',
    );
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Go to tile', 'Dismiss']);
    for (const b of buttons) click(b);
    expect(onShow).toHaveBeenCalledWith('f1');
    expect(onDismiss.mock.calls).toEqual([['f1'], ['f1']]);
    act(() => useBoard.setState({ flights: [flight({ lapsed: { ...lapsed, allowed: true } })] }));
    expect(host.textContent).toContain('Claude Code did not take your Allow for Shop');
  });

  it('says nothing once the flight has moved on from the question', () => {
    useBoard.setState({
      flights: [flight({ status: 'working', statusSince: 300 })],
      questions: [],
      expiredQuestions: [question],
    });
    expect(show().host.textContent).toBe('');
  });
});
