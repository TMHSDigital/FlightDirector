// The board's settings: its own saves, one at a time in the order they were made, and the
// settings the daemon pushes after a save from anywhere else (a pop-out, the Assistant). The
// daemon holds the settings; the board shows its copy.
import type { Settings } from '@fd/shared';
import { errorText } from '@fd/shared';
import { saveQueue } from './inOrder';

export interface SettingsSyncDeps {
  /** What the daemon has now, when the board starts. */
  initial: Settings;
  put: (next: Settings) => Promise<unknown>;
  /** Show these settings on the board (and apply what they set outside it, such as hotkeys). */
  show: (settings: Settings) => void;
  /** What the board shows now. */
  shown: () => Settings;
}

export function settingsSync(deps: SettingsSyncDeps): {
  save: (next: Settings) => Promise<void>;
  pushed: (settings: Settings) => void;
} {
  const saves = saveQueue();
  // The settings the daemon last accepted: a refused save puts the board back to them.
  let accepted = deps.initial;
  let pending = 0;
  return {
    save: (next) => {
      deps.show(next);
      pending++;
      return saves(() => deps.put(next)).then(
        () => {
          pending--;
          accepted = next;
        },
        (err: unknown) => {
          pending--;
          console.error('could not save settings:', err);
          // Unless a later change has replaced it, so the board never shows what was not saved.
          if (deps.shown() === next) deps.show(accepted);
          throw new Error(`Could not save the settings: ${errorText(err)}`);
        },
      );
    },
    // A push while a save of the board's own is on its way is that save's echo, or older than
    // it: the board keeps what it shows, and the save that follows is the latest.
    pushed: (settings) => {
      accepted = settings;
      if (pending === 0) deps.show(settings);
    },
  };
}
