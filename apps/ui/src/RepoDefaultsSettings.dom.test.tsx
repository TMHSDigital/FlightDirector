// @vitest-environment jsdom
import type { RepoDefaults, RepoDefaultsList } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { LaunchApi } from './daemon';
import {
  RepoDefaultsSettings,
  repoDefaultsFrom,
  repoForm,
  repoSummary,
} from './RepoDefaultsSettings';
import { click, render } from './testDom';

const SHOP = 'D:\\Work Repos\\shop';
const WEB = 'D:\\Work Repos\\web';

function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    const proto = Object.getPrototypeOf(el);
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function show(list: RepoDefaultsList, picked: string | null = null) {
  const launches = {
    repoDefaults: vi.fn(async () => list),
    setRepoDefaults: vi.fn(async (repo: string, defaults: RepoDefaults) => ({
      repos: [{ repo, ...defaults }],
    })),
    removeRepoDefaults: vi.fn(async () => ({ repos: [] })),
  };
  (window as unknown as { fd: unknown }).fd = { pickFolder: vi.fn(async () => picked) };
  const view = render(
    <RepoDefaultsSettings launches={launches as unknown as LaunchApi} shown={true} />,
  );
  await act(async () => {});
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
  const field = (label: string) =>
    [...view.host.querySelectorAll('label')]
      .find((l) => l.querySelector('span')?.textContent === label)
      ?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea') as
      | HTMLInputElement
      | HTMLTextAreaElement;
  return { ...view, launches, button, field };
}

describe('Settings, Repos (#511)', () => {
  it('lists repos with defaults, then the others used, each with what it keeps', async () => {
    const { host } = await show({
      repos: [{ repo: SHOP, base: 'develop', cap: 3, instructions: 'Keep it small.' }],
      used: [WEB],
    });
    const rows = [...host.querySelectorAll('.repo-defaults-row')].map((r) => r.textContent);
    expect(rows).toEqual([
      `${SHOP}from develop, at most 3 members, Director instructionsEdit`,
      `${WEB}No defaultsEdit`,
    ]);
  });

  it('opens a repo to edit its defaults, and saves them all for that repo', async () => {
    const { button, field, launches, host } = await show({ repos: [], used: [WEB] });
    click(button('Edit')[0] as HTMLElement);
    expect(button('Edit')[0]?.getAttribute('aria-expanded')).toBe('true');
    type(field('Base branch'), 'main');
    type(field('Test command'), 'pnpm test');
    type(field('Members at most'), '2');
    type(field("Instructions for this repo's Director"), 'Never change the migrations.');
    // No Remove for a repo with nothing saved.
    expect(button('Remove')).toEqual([]);
    click(button('Save')[0] as HTMLElement);
    await act(async () => {});
    expect(launches.setRepoDefaults).toHaveBeenCalledWith(WEB, {
      base: 'main',
      testCommand: 'pnpm test',
      cap: 2,
      instructions: 'Never change the migrations.',
    });
    // Closed and listed again.
    expect(host.querySelector('.repo-defaults-editor')).toBeNull();
    expect(launches.repoDefaults).toHaveBeenCalledTimes(2);
  });

  it('saves files to copy, one a line, and a setup step, and names a path it will not take (#639)', () => {
    const form = {
      ...repoForm({}),
      copyFiles: './.env\n\n packages/api/.env.local \nfixtures/\n',
      setup: ' pnpm install ',
    };
    const saved = repoDefaultsFrom(form);
    expect(saved).toEqual({
      copyFiles: ['.env', 'packages/api/.env.local', 'fixtures'],
      setup: 'pnpm install',
    });
    expect(repoDefaultsFrom(repoForm(saved as RepoDefaults))).toEqual(saved);
    expect(repoSummary(saved as RepoDefaults)).toBe('copies 3 paths, setup: pnpm install');
    expect(repoDefaultsFrom({ ...form, copyFiles: '.env\n../secrets' })).toMatch(
      /^\.\.\/secrets cannot/,
    );
  });

  it('says what to fix instead of saving, and removes a repo it has defaults for', async () => {
    const { button, field, launches, host } = await show({
      repos: [{ repo: SHOP, cap: 3 }],
      used: [],
    });
    click(button('Edit')[0] as HTMLElement);
    expect(field('Members at most').value).toBe('3');
    type(field('Members at most'), '40');
    click(button('Save')[0] as HTMLElement);
    expect(host.querySelector('.error')?.textContent).toMatch(/whole number from 1 to 12/);
    expect(launches.setRepoDefaults).not.toHaveBeenCalled();
    click(button('Remove')[0] as HTMLElement);
    await act(async () => {});
    expect(launches.removeRepoDefaults).toHaveBeenCalledWith(SHOP);
  });

  it('adds a repo picked with the folder picker', async () => {
    const { button, field, launches } = await show({ repos: [], used: [] }, SHOP);
    await act(async () => {
      (button('Add repo...')[0] as HTMLElement).click();
    });
    type(field('Base branch'), 'develop');
    click(button('Save')[0] as HTMLElement);
    await act(async () => {});
    expect(launches.setRepoDefaults).toHaveBeenCalledWith(SHOP, { base: 'develop' });
  });
});

describe('repoDefaultsFrom', () => {
  it('leaves out empty fields, and refuses what the daemon would', () => {
    const empty = repoForm({});
    expect(repoDefaultsFrom(empty)).toEqual({});
    expect(repoDefaultsFrom({ ...empty, mode: 'auto', base: ' develop ' })).toEqual({
      mode: 'auto',
      base: 'develop',
    });
    expect(repoDefaultsFrom({ ...empty, noMcp: true })).toEqual({ noMcp: true });
    expect(repoSummary({ noMcp: true })).toBe('without your MCP servers');
    expect(repoDefaultsFrom({ ...empty, base: '-x' })).toMatch(/not a valid branch name/);
    expect(repoDefaultsFrom({ ...empty, cap: '0' })).toMatch(/whole number/);
    expect(repoDefaultsFrom({ ...empty, instructions: 'x'.repeat(4001) })).toMatch(/at most 4000/);
    expect(repoSummary({})).toBe('No defaults');
  });
});
