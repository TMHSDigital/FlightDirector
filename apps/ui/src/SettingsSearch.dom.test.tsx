// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expect as announce, resetDrive } from './assistantDrive';
import { SettingsDialog } from './SettingsDialog';
import {
  labelText,
  SETTINGS_GROUPS,
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  type SettingsPage,
  searchSettings,
  settingsStart,
} from './settingsSearch';
import { useBoard } from './store';
import { click, find, press, render } from './testDom';

// Every API the dialog reads answers with nothing, so each page draws its own controls.
const nothing = (): unknown =>
  new Proxy(() => {}, {
    get: (_t, k) => (k === 'then' ? undefined : nothing()),
    apply: () => Promise.resolve([]),
  });

const open = (
  at: {
    page?: SettingsPage | 'last';
    setting?: string;
    onPage?: (page: SettingsPage) => void;
  } = {},
) =>
  render(
    <SettingsDialog
      initialPage={at.page}
      initialSetting={at.setting}
      onPage={at.onPage}
      launches={nothing() as never}
      phone={nothing() as never}
      apps={nothing() as never}
      onClose={() => {}}
      onHelp={() => {}}
      onSaveSettings={async () => {}}
      readAssistantLog={async () => []}
      onAssistantLevel={() => {}}
      onRestartAssistant={async () => {}}
    />,
  );

function type(box: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** The group and the tab that show. */
const shown = () => [
  document.querySelector('.settings-group[aria-current="true"] strong')?.textContent,
  find('.page-tabs [aria-selected="true"]').textContent,
];

const fd = window as unknown as { fd?: unknown };
beforeEach(() => {
  fd.fd = nothing();
});
afterEach(() => {
  delete fd.fd;
});

describe('searchSettings (#526)', () => {
  it('finds a setting by its label or another word for it, every word typed, in any case', () => {
    expect(searchSettings('chrome')).toEqual([
      {
        page: 'assistant',
        label: 'Assistant',
        protect: false,
        settings: ['Let it use Claude in Chrome'],
      },
    ]);
    expect(searchSettings('TEMPLATE').map((h) => h.page)).toEqual(['missions']);
    expect(searchSettings('trace delete')[0]?.settings).toEqual(['Delete traces']);
    expect(searchSettings('   ')).toEqual([]);
    expect(searchSettings('no such setting')).toEqual([]);
  });

  it('says which pages are the user alone, so their results stay protected', () => {
    expect(searchSettings('tailscale')[0]).toMatchObject({ page: 'phone', protect: true });
  });

  it('has every page in one group, and finds a page by its group', () => {
    const grouped = SETTINGS_GROUPS.flatMap((g) => g.pages);
    expect([...grouped].sort()).toEqual(SETTINGS_SECTIONS.map((s) => s.id).sort());
    expect(searchSettings('missions cap')[0]?.label).toBe('Flights, Missions');
    expect(searchSettings('devices and apps').map((h) => h.page)).toEqual(['phone', 'apps']);
  });

  it('knows every page', () => {
    const pages = new Set(SETTINGS_INDEX.map((e) => e.page));
    expect(SETTINGS_SECTIONS.filter((s) => !pages.has(s.id))).toEqual([]);
  });
});

describe('Settings search (#526)', () => {
  it('has every labelled control of every page in its table', () => {
    open();
    const missing: string[] = [];
    for (const section of SETTINGS_SECTIONS) {
      const page = find(`#settings-${section.id}`);
      // A label's own words are its first span when it has one; lists of items are not settings.
      const labels = [...page.querySelectorAll<HTMLElement>('label, h4')]
        .filter((el) => !el.closest('li'))
        .map((el) => {
          const own = el.matches('label') ? el.querySelector(':scope > span') : null;
          return labelText((own ?? el).textContent);
        })
        .filter(Boolean);
      for (const label of labels) {
        const known = SETTINGS_INDEX.some(
          (e) => e.page === section.id && label.startsWith(e.label),
        );
        if (!known) missing.push(`${section.id}: ${label}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('lists what it finds under each page, and a click opens the page with the setting shown', () => {
    open();
    const box = find<HTMLInputElement>('.settings-search');
    expect(document.activeElement).toBe(box);
    type(box, 'chrome');
    expect(document.querySelector('.settings-groups')).toBeNull();
    click(find<HTMLButtonElement>('.settings-hits button'));
    expect(shown()).toEqual(['Assistant', 'Assistant']);
    expect(find('.settings-found').textContent).toContain('Let it use Claude in Chrome');
    expect(box.value).toBe('');
  });

  it('keeps results for the Phone and Logs pages protected from window control', () => {
    open();
    type(find<HTMLInputElement>('.settings-search'), 'diagnostics');
    expect(find('.settings-hits button').hasAttribute('data-assistant-protected')).toBe(true);
  });
});

describe('Settings in groups (#769)', () => {
  const group = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('.settings-group')].find(
      (b) => b.querySelector('strong')?.textContent === name,
    ) as HTMLElement;
  const tabs = () => [...document.querySelectorAll<HTMLElement>('.page-tabs [role="tab"]')];
  afterEach(() => {
    resetDrive();
    useBoard.setState((s) => ({ layouts: { ...s.layouts, settingsPage: undefined } }));
  });

  it('opens a group on its first page, with the others as tabs, and one page at a time', () => {
    open();
    click(group('Flights'));
    expect(shown()).toEqual(['Flights', 'Claude Code']);
    expect(tabs().map((x) => x.textContent)).toEqual([
      'Claude Code',
      'Prompts',
      'Rules',
      'Worktrees',
      'Repos',
      'Missions',
    ]);
    click(tabs()[4] as HTMLElement);
    expect(shown()).toEqual(['Flights', 'Repos']);
    // The group that shows stays where it is.
    click(group('Flights'));
    expect(shown()).toEqual(['Flights', 'Repos']);
    const pages = [...document.querySelectorAll<HTMLElement>('.page > section')];
    expect(pages.filter((p) => !p.hidden).map((p) => p.id)).toEqual(['settings-repos']);
  });

  it('moves between groups with Up and Down, and between tabs with Left and Right', () => {
    open();
    press(group('You'), 'ArrowDown');
    expect(shown()).toEqual(['Flights', 'Claude Code']);
    press(tabs()[0] as HTMLElement, 'ArrowRight');
    expect(shown()).toEqual(['Flights', 'Prompts']);
    press(tabs()[1] as HTMLElement, 'ArrowLeft');
    expect(shown()).toEqual(['Flights', 'Claude Code']);
  });

  it('opens where it was last, and says each page it goes to', () => {
    useBoard.setState((s) => ({ layouts: { ...s.layouts, settingsPage: 'repos' } }));
    const seen: SettingsPage[] = [];
    open({ onPage: (p) => seen.push(p) });
    expect(shown()).toEqual(['Flights', 'Repos']);
    click(group('FlightDirector'));
    expect(seen).toEqual(['repos', 'updates']);
  });

  it('opens on the page a link asks for, with the setting the palette found', () => {
    useBoard.setState((s) => ({ layouts: { ...s.layouts, settingsPage: 'repos' } }));
    open({ page: 'assistant', setting: 'Let it use Claude in Chrome' });
    expect(shown()).toEqual(['Assistant', 'Assistant']);
    expect(find('.settings-found').textContent).toContain('Let it use Claude in Chrome');
  });

  it('shows a setting that is a page of its own by its tab', () => {
    open({ page: 'actions', setting: 'Quick actions' });
    expect(find('.settings-found').getAttribute('role')).toBe('tab');
  });

  it('forgets a page that is no longer there', () => {
    expect(settingsStart('last', 'gone', false)).toBe('notifications');
    expect(settingsStart('last', undefined, false)).toBe('notifications');
  });

  it('keeps the pages that are the user alone from the Assistant, whichever way it goes', () => {
    const alone = SETTINGS_SECTIONS.filter((s) => 'protect' in s).map((s) => s.id);
    expect(alone).toEqual(['rules', 'phone', 'apps', 'logs']);
    const seen: SettingsPage[] = [];
    open({ onPage: (p) => seen.push(p) });
    expect(group('Devices and apps').hasAttribute('data-assistant-protected')).toBe(true);
    announce('keydown', 1);
    // Keys on the group beside it.
    click(group('Assistant'));
    press(group('Assistant'), 'ArrowDown');
    expect(shown()).toEqual(['Assistant', 'Assistant']);
    // Keys on the tab beside it.
    click(group('Flights'));
    expect(tabs()[2]?.hasAttribute('data-assistant-protected')).toBe(true);
    click(tabs()[1] as HTMLElement);
    press(tabs()[1] as HTMLElement, 'ArrowRight');
    expect(shown()).toEqual(['Flights', 'Prompts']);
    // Enter in the search box.
    const box = find<HTMLInputElement>('.settings-search');
    type(box, 'tailscale');
    press(box, 'Enter');
    expect(document.querySelector('#settings-phone')?.hasAttribute('hidden')).toBe(true);
    // Where it was last, or a link.
    expect(settingsStart('last', 'phone', true)).toBe('notifications');
    expect(settingsStart('logs', undefined, true)).toBe('notifications');
    // And where it went is not where the user finds Settings next.
    expect(seen).toEqual(['notifications']);
  });
});

describe('Settings rough edges (#654)', () => {
  it('says it is checking for updates until main has answered', () => {
    open();
    expect(find('#settings-updates').textContent).toContain('Checking for updates...');
    expect(find('#settings-updates').textContent).not.toContain('Up to date.');
  });

  it('says why a member cap it puts back was not kept', () => {
    open();
    const cap = document.querySelector('.mission-defaults input') as HTMLInputElement;
    type(cap, '99');
    act(() => {
      cap.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(find('#settings-cap-error').textContent).toMatch(/^99 is not a whole number from 1 to/);
    expect(cap.value).toBe('');
    type(cap, '3');
    expect(document.querySelector('#settings-cap-error')).toBeNull();
  });
});
