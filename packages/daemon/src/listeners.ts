/**
 * Run one listener of a service so that a throw in it is logged and does not stop the others, or
 * the work that told them (#633): a change listener that threw inside PermissionDesk.ask would
 * leave a card with nothing awaiting its answer for ten minutes. `what` names the service in the
 * log line.
 */
export function guarded(run: () => void, what = 'a'): void {
  try {
    run();
  } catch (err) {
    console.error(`daemon: ${what} listener failed:`, err);
  }
}
