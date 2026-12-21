// @vitest-environment jsdom
import type { AssistantLogEntry } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AssistantLevelSettings } from './AssistantLevelSettings';
import { click, render } from './testDom';

function show(level: 'limited' | 'full' = 'limited', log: AssistantLogEntry[] = []) {
  const onLevel = vi.fn();
  const view = render(
    <AssistantLevelSettings level={level} onLevel={onLevel} readLog={async () => log} />,
  );
  const radios = () => [...view.host.querySelectorAll<HTMLInputElement>('input[type=radio]')];
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  return { ...view, onLevel, radios, button };
}

describe('AssistantLevelSettings', () => {
  it('turns Full on only after the warning is read and ticked', () => {
    const { host, onLevel, radios, button } = show();
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    expect(host.querySelector('.assistant-full-confirm')).toBeNull();
    click(radios()[1] as HTMLElement);
    // Choosing Full only opens the warning: nothing is saved yet, and Limited stays checked (#669).
    expect(onLevel).not.toHaveBeenCalled();
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    const confirm = host.querySelector('.assistant-full-confirm') as HTMLElement;
    expect(confirm.textContent).toMatch(/This is dangerous/);
    expect(confirm.textContent).toMatch(/Anything the Assistant reads can steer it/);
    const go = button('Let the Assistant act as me') as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    click(go);
    expect(onLevel).not.toHaveBeenCalled();
    click(confirm.querySelector('input[type=checkbox]') as HTMLElement);
    expect(go.disabled).toBe(false);
    click(go);
    expect(onLevel).toHaveBeenCalledExactlyOnceWith('full');
  });

  it('cancels without saving, and needs the tick again next time', () => {
    const { host, onLevel, radios, button } = show();
    click(radios()[1] as HTMLElement);
    click(host.querySelector('.assistant-full-confirm input[type=checkbox]') as HTMLElement);
    click(button('Cancel') as HTMLElement);
    expect(host.querySelector('.assistant-full-confirm')).toBeNull();
    expect(radios().map((r) => r.checked)).toEqual([true, false]);
    // Limited, clicked while the warning is open, closes it too.
    click(radios()[1] as HTMLElement);
    click(radios()[0] as HTMLElement);
    expect(host.querySelector('.assistant-full-confirm')).toBeNull();
    click(radios()[1] as HTMLElement);
    expect((button('Let the Assistant act as me') as HTMLButtonElement).disabled).toBe(true);
    expect(onLevel).not.toHaveBeenCalled();
  });

  it("offers the switch for an agent's cards, protected, and off unless saved on (#681)", () => {
    const onAgentCards = vi.fn();
    const { host } = render(
      <AssistantLevelSettings
        level="full"
        onLevel={() => {}}
        readLog={async () => []}
        onAgentCards={onAgentCards}
      />,
    );
    const box = [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find((b) =>
      b.closest('label')?.textContent?.includes("answer cards from a flight's agents"),
    ) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.hasAttribute('data-assistant-protected')).toBe(true);
    click(box);
    expect(onAgentCards).toHaveBeenCalledExactlyOnceWith(true);
    // Without a handler (no settings to save to), there is no switch.
    const bare = show('full');
    expect(bare.host.textContent).not.toContain("cards from a flight's agents");
  });

  it('says Full is on, and goes back to Limited in one click', () => {
    const { host, onLevel, radios } = show('full');
    expect(radios().map((r) => r.checked)).toEqual([false, true]);
    expect(host.querySelector('.assistant-full-on')?.textContent).toMatch(/Full is on/);
    click(radios()[0] as HTMLElement);
    expect(onLevel).toHaveBeenCalledExactlyOnceWith('limited');
  });

  it("marks its controls as not the Assistant's to use, and shows the log newest first", async () => {
    const { host, button } = show('limited', [
      { at: 1, by: 'Assistant', tool: 'stop_flight', text: 'Stopped api' },
      { at: 2, by: 'Assistant', tool: 'close_flight', text: 'Close api', outcome: 'deny' },
    ]);
    expect(host.querySelector('.assistant-level')?.hasAttribute('data-assistant-protected')).toBe(
      true,
    );
    await act(async () => {
      (button('Show the log') as HTMLElement).click();
    });
    const lines = [...host.querySelectorAll('.assistant-log li')].map((li) => li.textContent);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('close_flight Close api (deny)');
    expect(lines[1]).toContain('stop_flight Stopped api');
  });
});
