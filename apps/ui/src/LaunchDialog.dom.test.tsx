// @vitest-environment jsdom
import type { CreateMissionRequest, FlightInfo, LaunchesState } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LaunchApi } from './daemon';
import { LaunchDialog } from './LaunchDialog';
import { click, render } from './testDom';

const daily: LaunchesState = {
  launches: [{ name: 'Daily', flights: [{ name: 'api', repoPath: 'C:\\Work Repos\\api' }] }],
};

const flight = (over: Partial<FlightInfo> = {}): FlightInfo => ({
  id: 'f1',
  cwd: 'D:\\work\\api',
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

async function open(initialFlights?: FlightInfo[]) {
  const launches = {
    get: vi.fn(async () => daily),
    put: vi.fn(async () => {}),
    recent: vi.fn(async () => []),
    missionRepoDefaults: vi.fn(async () => ({})),
    branches: vi.fn(async () => []),
    issues: vi.fn(async () => []),
  } as unknown as LaunchApi;
  const view = render(
    <LaunchDialog
      launches={launches}
      initialFlights={initialFlights}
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

  it('opens filled in with flights passed to it, and saves them as a launch (#443)', async () => {
    const api = flight({
      name: 'api',
      args: ['--permission-mode', 'plan', '--model', 'opus'],
    });
    const web = flight({
      id: 'f2',
      cwd: 'D:\\work\\.flights\\shop\\web',
      color: '#dcdcaa',
      worktree: {
        repo: 'D:\\work\\shop',
        path: 'D:\\work\\.flights\\shop\\web',
        branch: 'flight/web',
        base: 'main',
      },
    });
    const assistant = flight({ id: 'f3', cwd: 'C:\\app\\assistant', role: 'assistant' });
    const { host, launches, button } = await open([api, web, assistant]);
    const names = [...host.querySelectorAll<HTMLInputElement>('.launch-rows .launch-name')].map(
      (i) => i.value,
    );
    // The Assistant is left out; the rest are rows in order, with the first flight's options.
    expect(names).toEqual(['api', 'web']);
    expect(
      [...host.querySelectorAll('.launch-rows .launch-path')].map((s) => s.textContent),
    ).toEqual(['D:\\work\\api', 'D:\\work\\shop']);
    expect(
      [...host.querySelectorAll<HTMLInputElement>('.launch-rows input[type="checkbox"]')].map(
        (i) => i.checked,
      ),
    ).toEqual([true, false, true, true]);
    expect(host.querySelector<HTMLInputElement>('input[list^="branches-"]')?.value).toBe(
      'flight/web',
    );
    expect(
      host.querySelector<HTMLInputElement>('input[placeholder="opus, sonnet, ..."]')?.value,
    ).toBe('opus');
    expect(host.querySelectorAll('select')[1]?.value).toBe('plan');
    const saveName = host.querySelector<HTMLInputElement>('.launch-save-name') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        saveName,
        'Morning set',
      );
      saveName.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      (button('Save launch') as HTMLElement).click();
    });
    expect(launches.put).toHaveBeenCalledExactlyOnceWith({
      launches: [
        daily.launches[0],
        {
          name: 'Morning set',
          flights: [
            {
              name: 'api',
              repoPath: 'D:\\work\\api',
              color: '#4e94ce',
              claudeArgs: ['--permission-mode', 'plan', '--model', 'opus'],
            },
            {
              name: 'web',
              repoPath: 'D:\\work\\shop',
              color: '#dcdcaa',
              claudeArgs: ['--permission-mode', 'plan', '--model', 'opus'],
              worktree: { branch: 'flight/web', base: 'main' },
            },
          ],
        },
      ],
    });
    expect([...host.querySelectorAll('p.muted')].map((p) => p.textContent)).toContain(
      'Saved "Morning set".',
    );
  });
});

describe('Require a recorded check before landing (#510)', () => {
  const launches = () =>
    ({
      get: vi.fn(async () => daily),
      put: vi.fn(async () => {}),
      recent: vi.fn(async () => []),
      missionRepoDefaults: vi.fn(async () => ({})),
      branches: vi.fn(async () => []),
      issues: vi.fn(async () => []),
    }) as unknown as LaunchApi;
  const checkbox = (host: HTMLElement) => {
    const label = [...host.querySelectorAll('label')].find(
      (l) => l.textContent === 'Require a recorded check before landing',
    );
    return label?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;
  };
  const show = async (mission: CreateMissionRequest | null) => {
    const view = render(
      <LaunchDialog
        launches={launches()}
        initialKind="mission"
        initialMission={mission}
        onLaunched={() => {}}
        onHelp={() => {}}
        onSaveSettings={() => {}}
        onClose={() => {}}
      />,
    );
    await act(async () => {});
    return view.host;
  };

  it('is off for a new mission, and can be ticked', async () => {
    const box = checkbox(await show(null));
    expect(box?.checked).toBe(false);
    click(box as HTMLElement);
    expect(box?.checked).toBe(true);
  });

  it('is ticked again for a mission like one that required it', async () => {
    const host = await show({ repo: 'D:\\work\\shop', goal: 'Add refunds.', requireCheck: true });
    expect(checkbox(host)?.checked).toBe(true);
  });
});
