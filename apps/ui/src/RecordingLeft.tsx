// How long Record a bug has left (#521), counted down each second: its own component, so only
// it renders that often.
import { useNow } from './time';

/** "12:04" for what is left until `until`, never below 0:00. */
export function timeLeftText(until: number, now: number): string {
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

export function RecordingLeft({ until }: { until: number }) {
  const now = useNow(1000);
  return <>{timeLeftText(until, now)}</>;
}
