// Small helpers for requests whose order matters: saves that must reach the daemon in the order
// they were made, and reads where only the answer to the latest request counts.

/**
 * A queue for saves of one thing (settings, layouts): each starts when the one before it has
 * ended, so an earlier save never reaches the daemon after a later one and overwrites it. A save
 * that fails does not hold up the next; its own promise still rejects.
 */
export function saveQueue(): <T>(save: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (save) => {
    const result = last.then(save);
    last = result.catch(() => undefined);
    return result;
  };
}

/**
 * For reads that can be asked for again before the first answer is back (a folder listed twice):
 * `begin(key)` marks a new request for `key` and returns a check that is true only while that
 * request is still the latest for it, so an older answer arriving late is dropped.
 */
export function latestOnly<K>(): (key: K) => () => boolean {
  const latest = new Map<K, number>();
  return (key) => {
    const mine = (latest.get(key) ?? 0) + 1;
    latest.set(key, mine);
    return () => latest.get(key) === mine;
  };
}

/**
 * Calls that come in a burst become one (#421): `fn` runs once, on the next turn of the event
 * loop, with the latest value. Flight pushes arrive one message per flight; each would otherwise
 * be a store update and a whole Board render.
 */
export function latestOnce<T>(
  fn: (value: T) => void,
  later: (run: () => void) => void = (run) => setTimeout(run, 0),
): (value: T) => void {
  let pending: { value: T } | null = null;
  return (value) => {
    const first = pending === null;
    pending = { value };
    if (!first) return;
    later(() => {
      const last = pending;
      pending = null;
      if (last) fn(last.value);
    });
  };
}
