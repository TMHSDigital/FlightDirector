// The Claude plan's usage windows (#640), as Claude Code gives them to a flight's status line, and
// what the board says of them. Pure, so it can be tested.
import { z } from 'zod';

/** One usage window: how much of it is used, and when it resets (ms since epoch). */
export const UsageWindow = z.object({
  usedPct: z.number().min(0).max(100),
  resetsAt: z.number().int().min(0),
});
export type UsageWindow = z.infer<typeof UsageWindow>;

/** The windows the board knows of, by name. */
export const USAGE_WINDOWS = ['fiveHour', 'sevenDay', 'spend'] as const;
export type UsageWindowName = (typeof USAGE_WINDOWS)[number];

/** What each window is called on the board. */
export const USAGE_WINDOW_LABELS: Record<UsageWindowName, string> = {
  fiveHour: '5-hour',
  sevenDay: 'Weekly',
  spend: 'Spend limit',
};

/** The newest reading of the plan's usage, from any flight, and when it came (ms since epoch). */
export const PlanUsage = z.object({
  windows: z.object({
    fiveHour: UsageWindow.optional(),
    sevenDay: UsageWindow.optional(),
    spend: UsageWindow.optional(),
  }),
  at: z.number().int().min(0),
});
export type PlanUsage = z.infer<typeof PlanUsage>;

/** Where a window turns amber on the board, and where it raises a toast. */
export const USAGE_WARN_PCT = 80;
export const USAGE_TOAST_PCT = 90;

/**
 * Claude Code's window as its status line input has it: used_percentage (0 to 100) and resets_at
 * (seconds since epoch). Anything else in the input is never read.
 */
const InputWindow = z.object({
  used_percentage: z.number().finite(),
  resets_at: z.number().finite().positive(),
});

/** Only the rate_limits of a status line's input; the rest (folders, session) is never kept. */
const StatusLineInput = z.object({
  rate_limits: z
    .object({
      five_hour: z.unknown().optional(),
      seven_day: z.unknown().optional(),
      spend_limit: z.unknown().optional(),
    })
    .optional(),
});

/**
 * The windows in a status line's input (docs/SPEC.md, Plan usage), or null when it has none (not a
 * subscriber, the session's first reply not yet in, a window past its reset). A window that does
 * not fit is left out.
 */
export function usageFromStatusLine(input: unknown, now: number): PlanUsage | null {
  const parsed = StatusLineInput.safeParse(input);
  const limits = parsed.success ? parsed.data.rate_limits : undefined;
  if (!limits) return null;
  const windows: PlanUsage['windows'] = {};
  const pairs = [
    ['fiveHour', limits.five_hour],
    ['sevenDay', limits.seven_day],
    ['spend', limits.spend_limit],
  ] as const;
  for (const [name, raw] of pairs) {
    const w = InputWindow.safeParse(raw);
    if (!w.success) continue;
    const resetsAt = Math.round(w.data.resets_at * 1000);
    if (resetsAt <= now) continue;
    windows[name] = {
      usedPct: Math.min(100, Math.max(0, w.data.used_percentage)),
      resetsAt,
    };
  }
  return Object.keys(windows).length > 0 ? { windows, at: now } : null;
}

/** The windows still to reset as of `now`, the most used first. */
export function usageWindows(
  usage: PlanUsage | null,
  now: number,
): { name: UsageWindowName; window: UsageWindow }[] {
  if (!usage) return [];
  return USAGE_WINDOWS.flatMap((name) => {
    const window = usage.windows[name];
    return window && window.resetsAt > now ? [{ name, window }] : [];
  }).sort((a, b) => b.window.usedPct - a.window.usedPct);
}

/** A percentage as the board says it: whole numbers, "<1%" for a little. */
export function pctText(pct: number): string {
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

/**
 * The line a flight's status line shows (the daemon's answer to it): every window's use, the most
 * used first. Empty with no reading.
 */
export function usageLine(usage: PlanUsage | null, now: number): string {
  const all = usageWindows(usage, now);
  if (all.length === 0) return '';
  return `Plan usage: ${all
    .map(({ name, window }) => `${USAGE_WINDOW_LABELS[name]} ${pctText(window.usedPct)}`)
    .join(', ')}`;
}
