import type { Settings } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { AssistantService, AssistantStore } from '../assistant.js';
import { ChangeJournal } from '../changes.js';
import type { FlightRegistry } from '../flights.js';
import { RepeatService } from '../repeat.js';
import { remoteSettingsChange, saveSettings } from './app.js';
import type { Services } from './types.js';

describe('saveSettings (#503)', () => {
  it('keeps the Full level and the repeat the last run saved, when a save comes first', async () => {
    const saved: Settings = {
      assistant: { mode: 'full', repeat: { action: 'needs-me', minutes: 15 } },
    };
    // settings.json is slow to read: the save arrives before the daemon has read it.
    let release: () => void = () => {};
    const slow = new Promise<void>((go) => {
      release = go;
    });
    let held = saved;
    const settings = {
      get: async () => {
        await slow;
        return held;
      },
      put: async (next: Settings) => {
        held = next;
      },
    };
    const registry = {
      list: () => [],
      onChange: () => {},
      announce: () => {},
    } as unknown as FlightRegistry;
    const assistant = new AssistantService({
      registry,
      settings,
      signIn: { state: () => ({ known: false }) as never, onChange: () => {} },
      store: new AssistantStore(null),
      folder: 'C:\\FlightDirector\\assistant',
    });
    const repeat = new RepeatService({
      flights: () => [],
      missions: () => [],
      hasDraft: () => false,
      type: () => false,
      asksWaiting: () => 0,
      settings,
      journal: new ChangeJournal(),
      log: async () => undefined,
    });
    void repeat.load();
    const services = { settings, registry, assistant, repeat } as unknown as Pick<
      Services,
      'settings' | 'registry' | 'assistant' | 'repeat'
    >;
    const saving = saveSettings(services, { toastOnDone: true });
    release();
    expect(await saving).toEqual({
      toastOnDone: true,
      assistant: { mode: 'full', repeat: { action: 'needs-me', minutes: 15 } },
    });
    expect(held).toEqual(await saving);
  });
});

describe('remoteSettingsChange (#637)', () => {
  it('names what changed, never the name itself', () => {
    expect(remoteSettingsChange({}, {})).toBe('');
    expect(
      remoteSettingsChange(
        {},
        { assistant: { remoteControl: true, remoteFlights: true, remoteName: 'Home' } },
      ),
    ).toBe("the Assistant on, every flight on, the Assistant's name set (from the next start)");
    expect(
      remoteSettingsChange({ assistant: { remoteControl: true, remoteName: 'Home' } }, {}),
    ).toBe("the Assistant off, the Assistant's name automatic (from the next start)");
  });
});
