// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SettingsDialog } from './SettingsDialog';
import { labelText, SETTINGS_INDEX, SETTINGS_SECTIONS, searchSettings } from './settingsSearch';
import { click, find, render } from './testDom';

// Every API the dialog reads answers with nothing, so each page draws its own controls.
const nothing = (): unknown =>
  new Proxy(() => {}, {
    get: (_t, k) => (k === 'then' ? undefined : nothing()),
    apply: () => Promise.resolve([]),
  });

const open = () =>
  render(
    <SettingsDialog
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
    expect(document.querySelector('.page-nav')).toBeNull();
    click(find<HTMLButtonElement>('.settings-hits button'));
    expect(find('.page-nav [aria-selected="true"]').textContent).toBe('Assistant');
    expect(find('.settings-found').textContent).toContain('Let it use Claude in Chrome');
    expect(box.value).toBe('');
  });

  it('keeps results for the Phone and Logs pages protected from window control', () => {
    open();
    type(find<HTMLInputElement>('.settings-search'), 'diagnostics');
    expect(find('.settings-hits button').hasAttribute('data-assistant-protected')).toBe(true);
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
