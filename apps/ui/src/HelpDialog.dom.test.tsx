// @vitest-environment jsdom

import { SUPPORT_URL } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HELP_TOPICS, HelpDialog } from './HelpDialog';
import { click, find, press, render } from './testDom';

describe('HelpDialog', () => {
  const openExternal = vi.fn();

  beforeEach(() => {
    openExternal.mockClear();
    (window as unknown as { fd: { openExternal: (url: string) => void } }).fd = { openExternal };
    // jsdom has no matchMedia or scrollIntoView, which the guide uses to jump to a topic.
    window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
    Element.prototype.scrollIntoView = () => undefined;
  });
  afterEach(() => {
    delete (window as { fd?: unknown }).fd;
  });

  it('has a section for every topic in its contents row', () => {
    render(<HelpDialog onClose={() => undefined} />);
    for (const t of HELP_TOPICS) expect(find(`#help-${t.id}`).querySelector('h3')).not.toBeNull();
  });

  it('shows one topic at a time, picked from the list or with the arrow keys', () => {
    render(<HelpDialog onClose={() => undefined} topic="missions" />);
    const shown = () => HELP_TOPICS.filter((t) => !find(`#help-${t.id}`).hidden).map((t) => t.id);
    expect(shown()).toEqual(['missions']);
    const tab = (id: string) => find(`.page-tab[data-page="${id}"]`);
    expect(tab('missions').getAttribute('aria-selected')).toBe('true');
    click(tab('tiles'));
    expect(shown()).toEqual(['tiles']);
    press(tab('tiles'), 'ArrowDown');
    expect(shown()).toEqual(['files-git']);
    expect(document.activeElement).toBe(tab('files-git'));
  });

  it('opens each topic at its top, not where it was left (#673)', () => {
    const scrolled: string[] = [];
    const before = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function (this: Element) {
      scrolled.push(this.id);
    } as typeof Element.prototype.scrollTo;
    try {
      render(<HelpDialog onClose={() => undefined} topic="missions" />);
      click(find('.page-tab[data-page="tiles"]'));
      expect(scrolled).toEqual(['help-missions', 'help-tiles']);
    } finally {
      Element.prototype.scrollTo = before;
    }
  });

  it("names every Settings page in Settings' own order", () => {
    render(<HelpDialog onClose={() => undefined} topic="settings" />);
    const pages = [...find('#help-settings').querySelectorAll('li > strong:first-child')].map(
      (el) => el.textContent,
    );
    expect(pages).toEqual([
      'Notifications',
      'Font size',
      'Hotkeys',
      'Worktrees',
      'Prompts',
      'Missions',
      'Repos',
      'Rules',
      'Assistant',
      'Devices',
      'Connected apps',
      'Claude Code',
      'Updates',
      'Logs',
      'About',
    ]);
  });

  it('opens the support page on GitHub, the only site Electron main opens', () => {
    render(<HelpDialog onClose={() => undefined} topic="support" />);
    const link = [...find('#help-support').querySelectorAll('button')].find(
      (b) => b.textContent === 'Open the support page on GitHub',
    ) as HTMLElement;
    click(link);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(SUPPORT_URL);
    const url = new URL(SUPPORT_URL);
    expect([url.protocol, url.hostname]).toEqual(['https:', 'github.com']);
    expect(url.pathname.endsWith('/SUPPORT.md')).toBe(true);
  });
});
