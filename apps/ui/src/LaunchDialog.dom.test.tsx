// @vitest-environment jsdom
import type { LaunchesState } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LaunchApi } from './daemon';
import { LaunchDialog } from './LaunchDialog';
import { click, render } from './testDom';

const daily: LaunchesState = {
  launches: [{ name: 'Daily', flights: [{ name: 'api', repoPath: 'C:\\Work Repos\\api' }] }],
};

async function open() {
  const launches = {
    get: vi.fn(async () => daily),
    put: vi.fn(async () => {}),
    recent: vi.fn(async () => []),
    missionRepoDefaults: vi.fn(async () => ({})),
    issues: vi.fn(async () => []),
  } as unknown as LaunchApi;
  const view = render(
    <LaunchDialog
      launches={launches}
      onLaunched={() => {}}
      onHelp={() => {}}
      onSaveSettings={() => {}}
      onClose={() => {}}
    />,
  );
  // The saved launches load.
  await act(async () => {});
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  return { ...view, launches, button };
}

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('LaunchDialog', () => {
  it('opens a new mission, not one saved as a loaded launch of flights (#381)', async () => {
    const { host, button } = await open();
    choose(host.querySelector('.launch-pick select') as HTMLSelectElement, 'Daily');
    expect(button('Delete')).toBeDefined();
    click(button('Mission') as HTMLElement);
    const saveAs = host.querySelector('input[placeholder="Name to save as"]') as HTMLInputElement;
    expect(saveAs.value).toBe('');
    // Nothing on this side offers to delete the launch of flights.
    expect(button('Delete')).toBeUndefined();
    expect((host.querySelector('.launch-pick select') as HTMLSelectElement).value).toBe('');
  });
});
