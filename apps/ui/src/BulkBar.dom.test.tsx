// @vitest-environment jsdom
import type { FlightInfo, PromptFlightsResponse } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BulkBar } from './BulkBar';
import { CONFIRM_MS } from './InlineConfirm';
import { useBoard } from './store';
import { click, find, press, render } from './testDom';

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
  ...over,
});

const API = flight('api');
const WEB = flight('web', { status: 'idle' });
const DOCS = flight('docs', { status: 'done' });
const OLD = flight('old', { status: 'exited', exit: { exitCode: 0 }, stopped: true });
const ALL = [API, WEB, DOCS, OLD];

function bar(selected: FlightInfo[] = ALL) {
  const props = {
    selected,
    isPopped: () => false,
    onRun: vi.fn(),
    onPrompt: vi.fn(
      async (ids: string[], _prompt: string): Promise<PromptFlightsResponse> => ({
        sent: ids,
        skipped: [],
      }),
    ),
    onClear: vi.fn(),
  };
  return { props, ...render(<BulkBar {...props} />) };
}
const button = (label: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.bulk-bar button')].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no ${label} button in the bar`);
  return found;
};
const labels = () =>
  [...document.querySelectorAll('.bulk-actions button')].map((b) => b.textContent);

afterEach(() => {
  vi.useRealTimers();
  useBoard.setState({ flights: [] });
});

describe('BulkBar', () => {
  it('shows nothing while no flight is selected, but keeps its status region', () => {
    bar([]);
    expect(document.querySelector('.bulk-bar')).toBeNull();
    expect(find('[role="status"]').textContent).toBe('');
  });

  it('says how many are selected, and how many each action reaches', () => {
    bar();
    expect(find('[role="status"]').textContent).toBe('4 flights selected');
    expect(find('.bulk-head span').textContent).toBe('4 selected');
    expect(labels()).toEqual([
      'Stop 3',
      'Stop and close 2',
      'Close 1',
      'Mute 3',
      'Show 4',
      'Save as launch 4',
      'Prompt 2',
    ]);
  });

  it('asks once, in place, before it stops the running ones', () => {
    const confirm = vi.spyOn(window, 'confirm');
    const { props } = bar();
    click(button('Stop 3'));
    const question = find('.bulk-bar .confirm-inline');
    expect(find('.confirm-question').textContent).toBe('Stop 3?');
    expect(question.getAttribute('aria-label')).toMatch(/^Stop 3 flights \(api, web, docs\)\? /);
    expect(document.activeElement?.textContent).toBe('Yes');
    expect(props.onRun).not.toHaveBeenCalled();
    click(button('Yes'));
    expect(props.onRun).toHaveBeenCalledExactlyOnceWith('stop', [API, WEB, DOCS]);
    expect(document.querySelector('.confirm-inline')).toBeNull();
    // Focus stays in the bar.
    expect(document.activeElement?.closest('.bulk-bar')).not.toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not ask again by itself when the selection comes back after a clear (#380)', () => {
    const { props, rerender } = bar([API]);
    click(button('Stop 1'));
    expect(find('.confirm-question').textContent).toBe('Stop 1?');
    rerender(<BulkBar {...props} selected={[]} />);
    rerender(<BulkBar {...props} selected={[API]} />);
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(labels()).toContain('Stop 1');
    expect(props.onRun).not.toHaveBeenCalled();
  });

  it('stops nothing on No, on Esc, or with no answer, and keeps the selection', () => {
    vi.useFakeTimers();
    const { props } = bar();
    click(button('Stop 3'));
    click(button('No'));
    click(button('Stop 3'));
    press(document.activeElement as HTMLElement, 'Escape');
    expect(document.querySelector('.confirm-inline')).toBeNull();
    click(button('Stop 3'));
    act(() => {
      vi.advanceTimersByTime(CONFIRM_MS);
    });
    expect(document.querySelector('.confirm-inline')).toBeNull();
    expect(props.onRun).not.toHaveBeenCalled();
    expect(props.onClear).not.toHaveBeenCalled();
  });

  it('closes, mutes, and shows without asking, each with its own flights', () => {
    const { props } = bar();
    click(button('Close 1'));
    expect(props.onRun).toHaveBeenLastCalledWith('close', [OLD]);
    click(button('Mute 3'));
    expect(props.onRun).toHaveBeenLastCalledWith('mute', [API, WEB, DOCS]);
    click(button('Show 4'));
    expect(props.onRun).toHaveBeenLastCalledWith('show', ALL);
    expect(document.querySelector('.confirm-inline')).toBeNull();
  });

  it('runs Save as launch for the savable selected flights, without asking (#443)', () => {
    const { props } = bar([API, flight('assistant', { role: 'assistant' })]);
    click(button('Save as launch 1'));
    expect(props.onRun).toHaveBeenCalledExactlyOnceWith('saveAsLaunch', [API]);
  });

  it('sends one prompt to the selected flights that are idle or done', async () => {
    useBoard.setState({ flights: ALL });
    const { props } = bar();
    const toggle = button('Prompt 2');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const box = find<HTMLTextAreaElement>('.bulk-bar textarea');
    expect(box.getAttribute('aria-label')).toBe('Prompt for the selected flights');
    const send = button('Send to 2');
    expect(send.disabled).toBe(true);
    act(() => {
      // React tracks a textarea's value, so it is set the way the browser sets it.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        box,
        'run the tests',
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(send.disabled).toBe(false);
    await act(async () => {
      send.click();
    });
    expect(props.onPrompt).toHaveBeenCalledExactlyOnceWith(['web', 'docs'], 'run the tests');
    expect(find('.prompt-report').textContent).toBe('Sent to 2 flights.');
  });

  it('keeps the prompt box, and what it reported, once no selected flight is idle', () => {
    const { props, rerender } = bar([WEB]);
    click(button('Prompt 1'));
    rerender(<BulkBar {...props} selected={[{ ...WEB, status: 'working' }]} />);
    expect(document.querySelector('.bulk-bar textarea')).not.toBeNull();
    expect(button('Send to 0').disabled).toBe(true);
    click(button('Prompt 0'));
    expect(document.querySelector('.bulk-bar textarea')).toBeNull();
  });

  it('clears the selection with Clear and with Esc, but Esc in the prompt only closes the box', () => {
    const { props } = bar();
    click(button('Clear'));
    expect(props.onClear).toHaveBeenCalledTimes(1);
    press(button('Close 1'), 'Escape');
    expect(props.onClear).toHaveBeenCalledTimes(2);
    click(button('Prompt 2'));
    press(find('.bulk-bar textarea'), 'Escape');
    expect(document.querySelector('.bulk-bar textarea')).toBeNull();
    expect(props.onClear).toHaveBeenCalledTimes(2);
  });
});

describe('BulkBar Stop and close (#247)', () => {
  it('asks once, in place, then stops and closes the finished ones', () => {
    const { props } = bar();
    click(button('Stop and close 2'));
    expect(find('.confirm-question').textContent).toBe('Stop and close 2?');
    expect(props.onRun).not.toHaveBeenCalled();
    click(button('Yes'));
    expect(props.onRun).toHaveBeenCalledTimes(1);
    expect(vi.mocked(props.onRun).mock.calls[0]?.[0]).toBe('stopClose');
    expect(vi.mocked(props.onRun).mock.calls[0]?.[1]).toHaveLength(2);
  });
});
