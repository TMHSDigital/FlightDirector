// @vitest-environment jsdom
import type { PromptFlightsResponse } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PromptBox } from './ListView';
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
});
