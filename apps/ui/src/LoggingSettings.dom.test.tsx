// @vitest-environment jsdom
import type { Settings } from '@fd/shared';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LoggingSettings } from './LoggingSettings';
import { timeLeftText } from './RecordingLeft';
import { render } from './testDom';

function show(settings: Settings) {
  const save = vi.fn(async (_next: Settings) => {});
  const view = render(<LoggingSettings settings={settings} onSaveSettings={save} />);
  const level = view.host.querySelector('select') as HTMLSelectElement;
  const box = (label: string) =>
    ([...view.host.querySelectorAll('input[type=checkbox]')].find((i) =>
      i.closest('label')?.textContent?.includes(label),
    ) ?? null) as HTMLInputElement | null;
  const content = box('Include content');
  const activity = box('Keep a record');
  return { ...view, save, level, content, activity };
}

describe('Settings, Logs: detailed logging', () => {
  it('is off, and turning it on saves the level', async () => {
    const { level, content, save } = show({ toastOnDone: true });
    expect(level.value).toBe('off');
    expect(content).toBeNull();
    await act(async () => {
      level.value = 'debug';
      level.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(save).toHaveBeenCalledWith({ toastOnDone: true, logging: { level: 'debug' } });
  });

  it('offers Include content once it is on, and turning it off drops the setting', async () => {
    const { level, content, save, host } = show({ logging: { level: 'trace' } });
    expect(host.textContent).toMatch(/what you type/i);
    await act(async () => {
      (content as HTMLInputElement).click();
    });
    expect(save).toHaveBeenLastCalledWith({ logging: { level: 'trace', content: true } });
    await act(async () => {
      level.value = 'off';
      level.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(save).toHaveBeenLastCalledWith({});
  });

  it('keeps the activity record unless turned off, and saves the switch (#517)', async () => {
    const { activity, save } = show({ toastOnDone: true });
    expect(activity?.checked).toBe(true);
    await act(async () => (activity as HTMLInputElement).click());
    expect(save).toHaveBeenLastCalledWith({ toastOnDone: true, activityRecord: false });
    const off = show({ activityRecord: false });
    expect(off.activity?.checked).toBe(false);
    await act(async () => (off.activity as HTMLInputElement).click());
    expect(off.save).toHaveBeenLastCalledWith({});
  });

  it("is the user's alone: window control refuses it", () => {
    const { host } = show({});
    expect(host.querySelector('[data-assistant-protected]')).not.toBeNull();
    for (const el of host.querySelectorAll('select, input')) {
      expect(el.closest('[data-assistant-protected]')).not.toBeNull();
    }
  });
});

describe('Settings, Logs: Record a bug (#521)', () => {
  const buttons = (host: HTMLElement) =>
    [...host.querySelectorAll('button')].map((b) => b.textContent);

  it('starts a recording, and is inside what window control refuses', async () => {
    const onRecord = vi.fn();
    const { host } = render(
      <LoggingSettings settings={{}} onSaveSettings={() => {}} onRecord={onRecord} />,
    );
    expect(buttons(host)).toEqual(['Record a bug']);
    await act(async () => (host.querySelector('button') as HTMLButtonElement).click());
    expect(onRecord).toHaveBeenCalledOnce();
    for (const el of host.querySelectorAll('button')) {
      expect(el.closest('[data-assistant-protected]')).not.toBeNull();
    }
  });

  it('counts down while it runs with Stop, then offers the copy for that time', async () => {
    const onStop = vi.fn();
    const onCopy = vi.fn();
    const until = Date.now() + 90_000;
    const props = {
      settings: {},
      onSaveSettings: () => {},
      onRecord: () => {},
      onStopRecording: onStop,
      onCopyRecording: onCopy,
    };
    const view = render(
      <LoggingSettings {...props} recording={{ active: { since: 0, until }, last: null }} />,
    );
    expect(view.host.textContent).toMatch(/Recording, 1:(30|29) left/);
    expect(buttons(view.host)).toEqual(['Stop recording']);
    await act(async () => (view.host.querySelector('button') as HTMLButtonElement).click());
    expect(onStop).toHaveBeenCalledOnce();
    view.rerender(
      <LoggingSettings {...props} recording={{ active: null, last: { since: 0, until: 1 } }} />,
    );
    expect(buttons(view.host)).toEqual(['Record a bug', 'Copy diagnostics for the recording']);
    await act(async () =>
      ([...view.host.querySelectorAll('button')][1] as HTMLButtonElement).click(),
    );
    expect(onCopy).toHaveBeenCalledOnce();
  });

  it('says the time left in minutes and seconds, never below zero', () => {
    expect(timeLeftText(1_000 + 754_000, 1_000)).toBe('12:34');
    expect(timeLeftText(1_000, 5_000)).toBe('0:00');
    expect(timeLeftText(60_500, 0)).toBe('1:01');
  });
});

describe('Settings, Logs: Delete traces (#622)', () => {
  const button = (host: HTMLElement, label: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === label) as
      | HTMLButtonElement
      | undefined;

  it('asks once more, deletes, says how many went, and is protected', async () => {
    const onDeleteTraces = vi.fn(async () => 3);
    const { host } = render(
      <LoggingSettings settings={{}} onSaveSettings={() => {}} onDeleteTraces={onDeleteTraces} />,
    );
    await act(async () => button(host, 'Delete traces')?.click());
    expect(onDeleteTraces).not.toHaveBeenCalled();
    await act(async () => button(host, 'Cancel')?.click());
    expect(button(host, 'Delete traces')).toBeDefined();
    await act(async () => button(host, 'Delete traces')?.click());
    await act(async () => button(host, 'Delete')?.click());
    expect(onDeleteTraces).toHaveBeenCalledOnce();
    expect(host.querySelector('[role=status]')?.textContent).toBe('Deleted 3 trace files.');
    for (const el of host.querySelectorAll('button')) {
      expect(el.closest('[data-assistant-protected]')).not.toBeNull();
    }
  });

  it('says why when it fails', async () => {
    const { host } = render(
      <LoggingSettings
        settings={{}}
        onSaveSettings={() => {}}
        onDeleteTraces={async () => {
          throw new Error('The folder is in use');
        }}
      />,
    );
    await act(async () => button(host, 'Delete traces')?.click());
    await act(async () => button(host, 'Delete')?.click());
    expect(host.querySelector('.error')?.textContent).toContain('The folder is in use');
  });
});
