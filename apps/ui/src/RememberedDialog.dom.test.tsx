// @vitest-environment jsdom
import type { FlightInfo } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { RememberedDialog } from './RememberedDialog';
import { useBoard } from './store';
import { find, render } from './testDom';

const flight = {
  id: 'f1',
  cwd: 'C:\\repos\\web',
  name: 'web',
  status: 'idle',
  remembered: [
    { id: 'r1', covers: 'every plain npm install command' },
    { id: 'r2', covers: 'the whole WebFetch tool' },
  ],
} as FlightInfo;
const button = (text: string) =>
  [...document.querySelectorAll('button')].filter((b) => b.textContent === text);

describe('RememberedDialog (#609)', () => {
  afterEach(() => useBoard.setState({ flights: [] }));

  it('lists what a flight may do without asking, each with Remove, and Remove all', async () => {
    useBoard.setState({ flights: [flight] });
    const forgot: [string, string | null][] = [];
    render(
      <RememberedDialog
        flight={flight}
        forget={async (id, answer) => {
          forgot.push([id, answer]);
        }}
        onClose={() => {}}
      />,
    );
    const items = [...document.querySelectorAll('.remembered-list li span')];
    expect(items.map((i) => i.textContent)).toEqual([
      'Every plain npm install command',
      'The whole WebFetch tool',
    ]);
    await act(async () => button('Remove')[1]?.click());
    await act(async () => button('Remove all')[0]?.click());
    expect(forgot).toEqual([
      ['f1', 'r2'],
      ['f1', null],
    ]);
    // As the daemon says it now, not as it was when the list opened.
    act(() => useBoard.setState({ flights: [{ ...flight, remembered: undefined }] }));
    expect(document.querySelector('.remembered-list')).toBeNull();
    expect(find('[role=dialog]').textContent).toContain('Nothing: every call');
  });

  it('says when one could not be removed', async () => {
    useBoard.setState({ flights: [flight] });
    render(
      <RememberedDialog
        flight={flight}
        forget={() => Promise.reject(new Error('no such flight'))}
        onClose={() => {}}
      />,
    );
    await act(async () => button('Remove')[0]?.click());
    expect(find('.error').textContent).toContain('no such flight');
  });
});
