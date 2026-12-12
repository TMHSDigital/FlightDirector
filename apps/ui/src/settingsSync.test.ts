import type { Settings } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { settingsSync } from './settingsSync';

function setup() {
  let shown: Settings = {};
  const puts: { next: Settings; done: (ok: boolean) => void }[] = [];
  const sync = settingsSync({
    initial: {},
    put: (next) =>
      new Promise((resolve, reject) => {
        puts.push({ next, done: (ok) => (ok ? resolve(undefined) : reject(new Error('no'))) });
      }),
    show: (s) => {
      shown = s;
    },
    shown: () => shown,
  });
  return { sync, puts, shown: () => shown };
}

describe('settingsSync', () => {
  it('shows a save made elsewhere, pushed by the daemon', () => {
    const t = setup();
    t.sync.pushed({ toastOnDone: true });
    expect(t.shown()).toEqual({ toastOnDone: true });
  });

  it("keeps its own save while it is on its way, its echo included, then shows what's pushed", async () => {
    const t = setup();
    const saving = t.sync.save({ terminalFontSize: 16 });
    expect(t.shown()).toEqual({ terminalFontSize: 16 });
    // An older push, or the echo, while the save waits: the board keeps its own.
    t.sync.pushed({});
    expect(t.shown()).toEqual({ terminalFontSize: 16 });
    await vi.waitFor(() => expect(t.puts).toHaveLength(1));
    t.puts[0]?.done(true);
    await saving;
    t.sync.pushed({ terminalFontSize: 16, toastOnDone: true });
    expect(t.shown()).toEqual({ terminalFontSize: 16, toastOnDone: true });
  });

  it('puts back what the daemon last accepted when a save is refused', async () => {
    const t = setup();
    t.sync.pushed({ toastOnDone: true });
    const saving = t.sync.save({ terminalFontSize: 20 });
    await vi.waitFor(() => expect(t.puts).toHaveLength(1));
    t.puts[0]?.done(false);
    await expect(saving).rejects.toThrow(/Could not save the settings/);
    expect(t.shown()).toEqual({ toastOnDone: true });
  });
});
