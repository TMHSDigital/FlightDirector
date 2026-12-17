// @vitest-environment jsdom
import type { PromptFlightsResponse } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PromptBox } from './ListView';
import { useBoard } from './store';
import { click, find, render } from './testDom';

function type(box: HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('PromptBox', () => {
  it('queues the prompt for a working flight when Send when it finishes is ticked (#344)', async () => {
    const onPrompt = vi.fn(
      async (ids: string[]): Promise<PromptFlightsResponse> => ({
        sent: [],
        skipped: [],
        queued: ids,
      }),
    );
    render(<PromptBox flightIds={['api']} which="ticked" onPrompt={onPrompt} />);
    type(find<HTMLTextAreaElement>('.prompt-box textarea'), 'then open a PR');
    click(find<HTMLInputElement>('.prompt-hold input'));
    await act(async () => {
      find<HTMLFormElement>('form.prompt-box').requestSubmit();
    });
    expect(onPrompt).toHaveBeenCalledExactlyOnceWith(['api'], 'then open a PR', true);
    expect(find('.prompt-report').textContent).toBe(
      'Sent to 0 flights. Queued for 1 when its turn ends.',
    );
  });

  it('offers no Send when it finishes where every flight is idle or done', () => {
    render(<PromptBox flightIds={['api']} which="selected" onPrompt={vi.fn()} offerHold={false} />);
    expect(document.querySelector('.prompt-hold')).toBeNull();
  });

  it('fills in a saved prompt on a line of its own, and sends nothing (#607)', () => {
    useBoard.setState({
      settings: { flightPrompts: [{ name: 'Tests', text: 'Run the tests and fix what fails.' }] },
    });
    const onPrompt = vi.fn();
    render(<PromptBox flightIds={['api']} which="ticked" onPrompt={onPrompt} />);
    const box = find<HTMLTextAreaElement>('.prompt-box textarea');
    type(box, 'First this.');
    click(find<HTMLButtonElement>('.prompt-chips button'));
    expect(box.value).toBe('First this.\nRun the tests and fix what fails.');
    expect(onPrompt).not.toHaveBeenCalled();
    useBoard.setState({ settings: {} });
  });

  it('shows no chips while there are no saved prompts', () => {
    render(<PromptBox flightIds={['api']} which="ticked" onPrompt={vi.fn()} />);
    expect(document.querySelector('.prompt-chips')).toBeNull();
  });
});
