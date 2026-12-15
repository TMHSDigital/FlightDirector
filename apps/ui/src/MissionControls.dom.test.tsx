// @vitest-environment jsdom
import type { MissionInfo } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MissionContext } from './boardContext';
import { missionPhaseText } from './constellation';
import { MissionControls } from './MissionControls';
import type { MissionActions } from './MissionPanel';
import { click, render } from './testDom';

const mission = (over: Partial<MissionInfo> = {}): MissionInfo => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Checkout',
  goal: 'Add refunds',
  repo: 'C:\\Users\\Jane Doe\\work\\shop',
  base: 'main',
  directorId: null,
  cap: 4,
  phase: 'working',
  plan: null,
  approved: true,
  started: [{ name: 'api', flightId: 'f1' }],
  owners: [],
  permissions: [],
  createdAt: 0,
  landedAt: null,
  ...over,
});

const actions = (over: Partial<MissionActions> = {}): MissionActions => ({
  loadLog: async () => {},
  approvePlan: async () => {},
  changePlan: async () => {},
  answerPermission: async () => {},
  showFlight: () => {},
  abandon: async () => {},
  resumeFlight: () => {},
  ...over,
});

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text);

const show = (m: MissionInfo, a: MissionActions) =>
  render(
    <MissionContext.Provider value={a}>
      <MissionControls mission={m} director={undefined} />
    </MissionContext.Provider>,
  );

describe('Pause and Resume mission (#510)', () => {
  it('pauses a running mission', async () => {
    const pause = vi.fn(async (_id: string, _paused: boolean) => {});
    show(mission(), actions({ pause }));
    expect(document.querySelector('.mission-paused')).toBeNull();
    click(button('Pause mission') as HTMLElement);
    await act(async () => {});
    expect(pause).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', true);
  });

  it('says a paused mission is paused, in plain words and not as needing you, and resumes it', async () => {
    const pause = vi.fn(async (_id: string, _paused: boolean) => {});
    show(mission({ pausedAt: 5 }), actions({ pause }));
    const note = document.querySelector('.mission-paused');
    expect(note?.textContent).toMatch(/^Paused by you\./);
    // Red is only for "needs you".
    expect(note?.classList.contains('mission-blocked')).toBe(false);
    expect(button('Pause mission')).toBeUndefined();
    click(button('Resume mission') as HTMLElement);
    await act(async () => {});
    expect(pause).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', false);
    expect(missionPhaseText(mission({ pausedAt: 5 }))).toBe('Paused by you');
    expect(missionPhaseText(mission({ pausedAt: 5, phase: 'landed' }))).toBe('Landed on main');
  });

  it('offers neither where pausing is not available (the phone), nor for a mission that is over', () => {
    show(mission(), actions());
    expect(button('Pause mission')).toBeUndefined();
    show(mission({ phase: 'landed', landedAt: 5 }), actions({ pause: async () => {} }));
    expect(button('Pause mission')).toBeUndefined();
  });
});
