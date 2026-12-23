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

async function open(initialFlights?: FlightInfo[], saved: LaunchesState = daily) {
  const launches = {
    get: vi.fn(async () => saved),
    put: vi.fn(async () => {}),
    recent: vi.fn(async () => []),
    missionRepoDefaults: vi.fn(async () => ({})),
    repoDefaultsFor: vi.fn(async () => ({})),
    branches: vi.fn(async () => []),
    issues: vi.fn(async () => []),
  } as unknown as LaunchApi;
  const view = render(
    <LaunchDialog
      launches={launches}
      initialFlights={initialFlights}
      onLaunched={() => {}}
      onHelp={() => {}}
      onOpenMoved={() => {}}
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

  it('continues a past conversation from a row, with no prompt or worktree (#645)', async () => {
    const { host, button, launches } = await open();
    launches.start = vi.fn(async () => ({ started: [], failed: [] }));
    choose(host.querySelector('.launch-pick select') as HTMLSelectElement, 'Daily');
    choose(host.querySelector('.launch-conversation') as HTMLSelectElement, 'pick');
    expect((button('Prompt') as HTMLButtonElement).disabled).toBe(true);
    expect((host.querySelector('.launch-rows .launch-wt input') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(host.querySelector('.launch-conversation-note')?.textContent).toContain('choose one');
    click(button('Launch 1') as HTMLElement);
    await act(async () => {});
    expect(launches.start).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'api', conversation: 'pick' }),
    ]);
  });

  it('clears Claude in Chrome on New launch after a launch that used it (#613)', async () => {
    const browser = {
      name: 'Browser',
      flights: [{ name: 'web', repoPath: 'C:\\Work Repos\\web', claudeArgs: ['--chrome'] }],
    };
    const { host } = await open(undefined, { launches: [...daily.launches, browser] });
    const chrome = () =>
      (host.querySelector('.launch-chrome input') as HTMLInputElement | null)?.checked;
    const pick = host.querySelector('.launch-pick select') as HTMLSelectElement;
    choose(pick, 'Browser');
    expect(chrome()).toBe(true);
    choose(pick, '');
    expect(chrome()).toBe(false);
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
    expect([...host.querySelectorAll<HTMLSelectElement>('.launch-field select')][0]?.value).toBe(
      'plan',
    );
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
      repoDefaultsFor: vi.fn(async () => ({})),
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
        onOpenMoved={() => {}}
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

describe("a repo's defaults (#511)", () => {
  const shop = 'D:\\Work Repos\\shop';
  const launches = () =>
    ({
      get: vi.fn(async () => ({ launches: [] })),
      put: vi.fn(async () => {}),
      recent: vi.fn(async () => []),
      missionRepoDefaults: vi.fn(async () => ({ testCommand: 'npm test', cap: 2 })),
      repoDefaultsFor: vi.fn(async (folder: string) =>
        folder === shop
          ? {
              base: 'develop',
              mode: 'acceptEdits',
              cap: 4,
              testCommand: 'pnpm test',
              instructions: 'Run pnpm verify before landing.',
            }
          : {},
      ),
      branches: vi.fn(async () => []),
      issues: vi.fn(async () => []),
    }) as unknown as LaunchApi;
  const field = (host: HTMLElement, label: string) =>
    [...host.querySelectorAll('label')]
      .find((l) => l.querySelector('span')?.textContent === label)
      ?.querySelector<HTMLInputElement | HTMLSelectElement>('input, select') ?? null;

  it("fills a new folder's From and the permission mode from them, and they can still be changed", async () => {
    const { host } = render(
      <LaunchDialog
        launches={launches()}
        initialFolder={shop}
        onLaunched={() => {}}
        onHelp={() => {}}
        onOpenMoved={() => {}}
        onSaveSettings={() => {}}
        onClose={() => {}}
      />,
    );
    await act(async () => {});
    click(host.querySelector('.launch-wt input[type="checkbox"]') as HTMLElement);
    const from = host.querySelector<HTMLInputElement>('input[placeholder="HEAD"]');
    expect(from?.value).toBe('develop');
    const mode = field(host, 'Permission mode') as HTMLSelectElement;
    expect(mode.value).toBe('acceptEdits');
    choose(mode, 'plan');
    expect(mode.value).toBe('plan');
  });

  it("starts a new mission from them over the last mission's, and says the Director gets the instructions", async () => {
    const { host } = render(
      <LaunchDialog
        launches={launches()}
        initialKind="mission"
        initialMission={{ repo: shop, goal: 'Add refunds.' }}
        onLaunched={() => {}}
        onHelp={() => {}}
        onOpenMoved={() => {}}
        onSaveSettings={() => {}}
        onClose={() => {}}
      />,
    );
    await act(async () => {});
    expect(field(host, 'Base branch')?.value).toBe('develop');
    expect(field(host, 'Members at most')?.value).toBe('4');
    expect(field(host, 'Test command')?.value).toBe('pnpm test');
    expect(field(host, 'Permission mode')?.value).toBe('acceptEdits');
    expect(host.textContent).toContain('standing instructions for this repo');
    // Not typed into the form: the daemon adds them to the brief.
    expect(host.textContent).not.toContain('Run pnpm verify before landing.');
  });

  it('changes nothing for a repo with none', async () => {
    const { host } = render(
      <LaunchDialog
        launches={launches()}
        initialFolder="D:\\Work Repos\\web"
        onLaunched={() => {}}
        onHelp={() => {}}
        onOpenMoved={() => {}}
        onSaveSettings={() => {}}
        onClose={() => {}}
      />,
    );
    await act(async () => {});
    click(host.querySelector('.launch-wt input[type="checkbox"]') as HTMLElement);
    expect(host.querySelector<HTMLInputElement>('input[placeholder="HEAD"]')?.value).toBe('');
    expect((field(host, 'Permission mode') as HTMLSelectElement).value).toBe('');
  });
});
