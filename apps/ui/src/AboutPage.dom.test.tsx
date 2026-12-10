// @vitest-environment jsdom
import { CHANGELOG_URL, DONATE_URL, SECURITY_URL, SPONSOR_URL, SUPPORT_URL } from '@fd/shared';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutPage } from './SettingsDialog';
import { click, render } from './testDom';

describe('Settings, About', () => {
  const openExternal = vi.fn();
  const openLegal = vi.fn();

  beforeEach(() => {
    openExternal.mockClear();
    openLegal.mockReset();
    (window as unknown as { fd: unknown }).fd = { openExternal, openLegal };
  });
  afterEach(() => {
    delete (window as { fd?: unknown }).fd;
  });

  const button = (label: string) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent === label);
    if (!b) throw new Error(`no button ${label}`);
    return b;
  };

  it('opens each link through main, the fixed ones only', () => {
    render(<AboutPage />);
    for (const [label, url] of [
      ['Changelog', CHANGELOG_URL],
      ['Support page', SUPPORT_URL],
      ['Report a security problem', SECURITY_URL],
      ['GitHub Sponsors', SPONSOR_URL],
      ['Buy Me a Coffee', DONATE_URL],
    ] as const) {
      openExternal.mockClear();
      click(button(label));
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
    }
  });

  it('asks main for a licence file by name, and says when it is not there', async () => {
    openLegal.mockResolvedValue(false);
    render(<AboutPage />);
    await act(async () => click(button('Third-party notices')));
    expect(openLegal).toHaveBeenCalledExactlyOnceWith('notices');
    expect(document.body.textContent).toContain('installed app only');

    openLegal.mockResolvedValue(true);
    await act(async () => click(button('Licence')));
    expect(openLegal).toHaveBeenLastCalledWith('licence');
    expect(document.body.textContent).not.toContain('installed app only');
  });
});
