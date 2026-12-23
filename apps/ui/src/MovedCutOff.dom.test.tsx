// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { MovedCutOff } from './MovedCutOff';
import { click, render } from './testDom';

it('says what became of a switch that was cut off, until the user has read it', async () => {
  const api = {
    movedNotice: vi.fn(async () => 'The folder was put back as it was.'),
    movedNoticeSeen: vi.fn(async () => {}),
  };
  const { host } = render(<MovedCutOff api={api} />);
  await act(async () => {});
  expect(host.querySelector('[role=status]')?.textContent).toContain('put back as it was');
  click(host.querySelector('button') as HTMLElement);
  expect(host.textContent).toBe('');
  expect(api.movedNoticeSeen).toHaveBeenCalled();
});
