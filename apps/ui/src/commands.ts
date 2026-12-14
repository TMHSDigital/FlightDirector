import { fuzzyScore } from './fuzzy';

/** One thing the switcher's command mode can do (#251): an app action or a flight's own action. */
export interface Command {
  id: string;
  label: string;
  /** Its hotkey, shown beside it, when it has one. */
  hotkey?: string;
  /**
   * Only the user's (#496): quitting, and the Assistant's own commands. Marked
   * data-assistant-protected, left out while the Assistant uses the window, and not run then.
   */
  protected?: boolean;
  run: () => void;
}

/** What starts command mode in the switcher, as in VS Code. */
export const COMMAND_PREFIX = '>';
/** What starts searching every flight's terminal text (#331). */
export const SEARCH_PREFIX = '?';

/** The text to search every flight's terminal for, or null while not searching. */
export function searchQuery(input: string): string | null {
  const trimmed = input.trimStart();
  return trimmed.startsWith(SEARCH_PREFIX) ? trimmed.slice(SEARCH_PREFIX.length).trim() : null;
}

/** The command-mode query, or null while the switcher is finding flights. */
export function commandQuery(input: string): string | null {
  const trimmed = input.trimStart();
  return trimmed.startsWith(COMMAND_PREFIX) ? trimmed.slice(COMMAND_PREFIX.length).trim() : null;
}

/**
 * The commands for a query: all of them, in their own order, for none; otherwise those whose
 * label has the query's letters in order, best first (ties keep their order). Each word of the
 * query is matched on its own, so "stop api" finds "Stop api" and "Stop and close api".
 */
export function rankCommands(commands: readonly Command[], query: string): Command[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...commands];
  const scored: { command: Command; score: number; at: number }[] = [];
  commands.forEach((command, at) => {
    let score = 0;
    for (const word of words) {
      const s = fuzzyScore(word, command.label);
      if (s === null) return;
      score += s;
    }
    scored.push({ command, score, at });
  });
  return scored.sort((a, b) => b.score - a.score || a.at - b.at).map((s) => s.command);
}
