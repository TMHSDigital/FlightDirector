// What a failed answer that gave no reason of its own means, in a sentence rather than "HTTP 500"
// (#655). The board and the phone page both use it.

export function unexplained(status: number): string {
  if (status === 401) return 'FlightDirector did not accept this window. Reload it (Ctrl+R).';
  if (status === 404) return 'That is no longer there.';
  if (status >= 500) {
    return 'FlightDirector could not do that because of a problem of its own. daemon.log (Settings, Logs) has the details.';
  }
  return `FlightDirector refused that (${status}).`;
}
