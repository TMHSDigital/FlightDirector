import {
  type PlanUsage,
  pctText,
  USAGE_WARN_PCT,
  USAGE_WINDOW_LABELS,
  usageWindows,
} from '@fd/shared';
import { useEffect, useState } from 'react';
import { useBoard } from './store';
import { elapsed } from './time';

/** How often the meter looks again: a window resets, and the reading ages. */
const TICK_MS = 60_000;

/** A reset time as the meter says it: the time today, or the day and time later. */
export function resetText(at: number, now: number): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return when.toDateString() === new Date(now).toDateString()
    ? time
    : `${when.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/**
 * What the meter says (#640): the most used window and when it resets, every window in its
 * title with how old the reading is, and whether it is past USAGE_WARN_PCT. Null with no reading.
 */
export function usageMeter(
  usage: PlanUsage | null,
  now: number,
): { text: string; title: string; warn: boolean; pct: number } | null {
  const all = usageWindows(usage, now);
  const top = all[0];
  if (!usage || !top) return null;
  const line = ({ name, window }: (typeof all)[number]) =>
    `${USAGE_WINDOW_LABELS[name]}: ${pctText(window.usedPct)} used, resets ${resetText(window.resetsAt, now)}`;
  return {
    text: `${USAGE_WINDOW_LABELS[top.name]} usage ${pctText(top.window.usedPct)}, resets ${resetText(top.window.resetsAt, now)}`,
    title: `The plan's usage, as a flight last reported it (${elapsed(now - usage.at)} ago):\n${all.map(line).join('\n')}`,
    warn: top.window.usedPct >= USAGE_WARN_PCT,
    pct: top.window.usedPct,
  };
}

/**
 * The plan's most used window at the foot of the sidebar (docs/SPEC.md, Plan usage): quiet, amber
 * past USAGE_WARN_PCT (never red: that is for flights that need you). Nothing shows before a
 * flight has reported the windows.
 */
export function UsageMeter() {
  const usage = useBoard((s) => s.usage);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const meter = usageMeter(usage, Math.max(now, usage?.at ?? 0));
  if (!meter) return null;
  return (
    <div className={`usage-meter${meter.warn ? ' usage-warn' : ''}`} title={meter.title}>
      <span className="usage-bar" aria-hidden="true">
        <span style={{ width: `${Math.round(meter.pct)}%` }} />
      </span>
      {meter.text}
    </div>
  );
}

/**
 * A note where flights are about to start (the Launch dialog, a mission's plan): the plan's most
 * used window, once past USAGE_WARN_PCT (#640). Nothing below it, or with no reading.
 */
export function UsageNote() {
  const usage = useBoard((s) => s.usage);
  const now = Date.now();
  const top = usageWindows(usage, now)[0];
  if (!top || top.window.usedPct < USAGE_WARN_PCT) return null;
  return (
    <p className="usage-note">
      {USAGE_WINDOW_LABELS[top.name]} plan usage is at {pctText(top.window.usedPct)}, until{' '}
      {resetText(top.window.resetsAt, now)}. Flights stop when it runs out.
    </p>
  );
}
