// @vitest-environment jsdom
import type { MissionInfo } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { historyMatches, historyOutcome, MissionHistory, repoFolder } from './MissionHistory';
import { click, find, press, render } from './testDom';

const mission = (id: string, over: Partial<MissionInfo> = {}): MissionInfo => ({
  id,
  name: id,
  goal: 'g',
  repo: 'C:\\Users\\Jane Doe\\work\\shop',
  base: 'main',
  directorId: null,
  cap: 4,
  phase: 'landed',
  plan: null,
  approved: true,
  started: [],
  owners: [],
  permissions: [],
  createdAt: Date.UTC(2026, 11, 1, 12),
  landedAt: Date.UTC(2026, 11, 3, 12),
  ...over,
});

const MISSIONS = [
  mission('Refunds'),
  mission('Search', { phase: 'abandoned', repo: 'D:\\code\\catalog', landedAt: null }),
  mission('Docs pass', { phase: 'stopped', repo: '/home/jane/site/', landedAt: null }),
];

/** Type into a field React controls: set the value past React's own setter, then tell it. */
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const names = () =>
  [...document.querySelectorAll('.mission-history li .recent-start')].map((b) => b.textContent);
const box = () => document.querySelector<HTMLInputElement>('.history-filter input');

function history(missions = MISSIONS) {
  const onOpen = vi.fn();
  render(<MissionHistory missions={missions} open onToggle={() => {}} onOpen={onOpen} />);
  return onOpen;
}

describe('Mission history rows (#444)', () => {
  it('shows the name, then the repo folder, how it ended, and the day', () => {
    const onOpen = history();
    const rows = [...document.querySelectorAll('.mission-history li')];
    expect(rows.map((li) => li.querySelector('.recent-start')?.textContent)).toEqual([
      'Refunds',
      'Search',
      'Docs pass',
    ]);
    const how = rows.map((li) => li.querySelector('.history-how')?.textContent ?? '');
    expect(how[0]).toMatch(/^shop · Landed · .*2026$/);
    expect(how[1]).toMatch(/^catalog · Abandoned · /);
    expect(how[2]).toMatch(/^site · Stopped · /);
    click(rows[1]?.querySelector('.recent-start') as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith('Search', 'Search');
  });

  it('names the repo folder and the outcome in plain words', () => {
    expect(repoFolder('C:\\Users\\Jane Doe\\work\\shop')).toBe('shop');
    expect(repoFolder('D:\\My Repo\\')).toBe('My Repo');
    expect(repoFolder('/home/jane/site')).toBe('site');
    expect(historyOutcome(mission('a'))).toBe('Landed');
    expect(historyOutcome(mission('a', { phase: 'abandoned' }))).toBe('Abandoned');
    expect(historyOutcome(mission('a', { phase: 'stopped' }))).toBe('Stopped');
  });
});

describe('Mission history filter (#444)', () => {
  it('matches name, repo, and outcome, in any case, every word', () => {
    const [refunds, search] = MISSIONS as [MissionInfo, MissionInfo];
    expect(historyMatches(refunds, 'REF')).toBe(true);
    expect(historyMatches(refunds, 'shop landed')).toBe(true);
    expect(historyMatches(refunds, 'shop abandoned')).toBe(false);
    expect(historyMatches(search, 'catalog')).toBe(true);
    expect(historyMatches(search, 'Abandoned')).toBe(true);
    expect(historyMatches(search, '')).toBe(true);
  });

  it('opens from its button with focus in the box, and filters as you type', () => {
    history();
    expect(box()).toBeNull();
    click(find('.mission-history .flight-filter-open'));
    const input = box() as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    type(input, 'abandoned');
    expect(names()).toEqual(['Search']);
    type(input, 'SITE');
    expect(names()).toEqual(['Docs pass']);
    type(input, 'nothing like it');
    expect(names()).toEqual([]);
    expect(find('.history-none').textContent).toBe('No past mission matches.');
  });

  it('shows every match past the first five, and no More while filtering', () => {
    const many = Array.from({ length: 8 }, (_, i) => mission(`Mission ${i}`));
    history(many);
    expect(names()).toHaveLength(5);
    expect(find('.mission-history .sidebar-link').textContent).toBe('More (3)');
    click(find('.mission-history .flight-filter-open'));
    type(box() as HTMLInputElement, 'mission');
    expect(names()).toHaveLength(8);
    expect(document.querySelector('.mission-history .sidebar-link')).toBeNull();
  });

  it('closes on Esc, clears the filter, and hands focus back to its button', () => {
    history();
    click(find('.mission-history .flight-filter-open'));
    type(box() as HTMLInputElement, 'search');
    expect(names()).toEqual(['Search']);
    press(box() as HTMLInputElement, 'Escape');
    expect(box()).toBeNull();
    expect(names()).toEqual(['Refunds', 'Search', 'Docs pass']);
    expect(document.activeElement).toBe(find('.mission-history .flight-filter-open'));
  });
});
