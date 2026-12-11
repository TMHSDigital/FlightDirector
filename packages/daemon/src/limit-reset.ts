// When a usage limit resets, read from what Claude Code says about it (#363): "resets 3pm",
// "reset at 3:30 PM", "resets 15:00", or a Unix time after a bar ("...|1712345678"). The clock
// time is taken as the PC's local time, the next time it comes round. Pure.

/** The reset time in ms, or null when the text names none. */
export function limitResetAt(details: string | undefined, now: number): number | null {
  if (!details) return null;
  const stamp = /\|(\d{10})\b/.exec(details);
  if (stamp) {
    const at = Number(stamp[1]) * 1000;
    return at > now ? at : null;
  }
  const m = /\bresets?\b(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(details);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const half = m[3]?.toLowerCase();
  if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return null;
  // Without am or pm and without minutes, a bare "resets 3" is too vague to act on.
  if (!half && !m[2]) return null;
  if (half === 'pm' && hour < 12) hour += 12;
  if (half === 'am' && hour === 12) hour = 0;
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}
