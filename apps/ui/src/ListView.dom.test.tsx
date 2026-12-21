// @vitest-environment jsdom
import type { FlightInfo } from '@fd/shared';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AssistantInList } from './AssistantListPanel';
import { RowHandlersContext } from './boardContext';
import type { DaemonClient } from './client';
import type { RowHandlers } from './FlightRow';
import { ListView } from './ListView';
import { useBoard } from './store';
import { click, find, render } from './testDom';

vi.mock('./AssistantListPanel', () => ({ AssistantListPanel: () => null }));

const flight = (id: string, pr?: FlightInfo['pr']): FlightInfo => ({
  id,
  cwd: `C:\\work\\${id}`,
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: id,
  color: '#4e94ce',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  ...(pr === undefined ? {} : { pr }),
});

const onShowPr = vi.fn();
const show = (flights: FlightInfo[]) => {
  useBoard.setState({ flights });
  render(
    <RowHandlersContext.Provider value={{ onShowPr } as unknown as RowHandlers}>
      <ListView
        api={null}
        client={{} as DaemonClient}
        onOpen={() => {}}
        onPrompt={async () => ({ sent: [], skipped: [] })}
        assistant={{} as AssistantInList}
      />
    </RowHandlersContext.Provider>,
  );
};
const names = () => [...document.querySelectorAll('.list-name')].map((el) => el.textContent);
const chip = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('.pr-filters button')].find((b) =>
    b.textContent?.startsWith(text),
  ) as HTMLElement;

beforeEach(() => {
  onShowPr.mockClear();
  vi.stubGlobal('fd', { hasEditor: async () => false });
});

it('shows each pull request, and filters to the ones that fail or are missing (#643)', () => {
  show([
    flight('api', { number: 7, state: 'open', checks: 'failing' }),
    flight('web', { number: 8, state: 'merged', checks: null }),
    flight('docs', null),
    flight('local'),
  ]);
  const chips = [...document.querySelectorAll('td .pr-chip')];
  expect(chips.map((c) => c.textContent)).toEqual(['#7 checks failing', '#8 merged']);
  expect(chips[0]?.className).toContain('pr-chip-failing');
  expect(chips[1]?.className).toContain('pr-chip-over');
  click(chips[0] as HTMLElement);
  expect(onShowPr).toHaveBeenCalledWith(expect.objectContaining({ id: 'api' }));

  // Every flight ticked, then filtered: the prompt goes only to the ones shown.
  click(find('th input'));
  expect(find('.prompt-box .primary').textContent).toBe('Send to 4');
  click(chip('PR checks failing 1'));
  expect(names()).toEqual(['api']);
  expect(find('.prompt-box .primary').textContent).toBe('Send to 1');
  click(chip('No PR yet 1'));
  // Not one whose pull request is unknown.
  expect(names()).toEqual(['docs']);
  click(chip('No PR yet 1'));
  expect(names()).toHaveLength(4);
});

it('offers no filter where no pull request is known (#643)', () => {
  show([flight('local')]);
  expect(document.querySelector('.pr-filters')).toBeNull();
});
