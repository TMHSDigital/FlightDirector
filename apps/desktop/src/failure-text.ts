// What Electron main's error dialogs say when FlightDirector cannot start, stops, or cannot
// restart (#655): what happened in plain words, what it means for the flights, and where to look,
// never "Error: ..." or raw log lines. The detail stays in daemon.log.

/** An error's own message, without the "Error: " String() puts in front. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The dialog when FlightDirector could not start. */
export function startFailure(err: unknown, logs: string): string {
  return `${errorMessage(err)}\n\nNo flight was stopped: flights from your last run can still be resumed once it starts. daemon.log in ${logs} says more.`;
}

/** The dialog's message and detail when the background service stopped unexpectedly. */
export function stopped(logs: string, unsavedEdits: boolean): { message: string; detail: string } {
  return {
    message: "FlightDirector's background service stopped unexpectedly.",
    detail: `Your flights stopped with it. Restart to resume them.${
      unsavedEdits
        ? ' Restarting reloads the board, so unsaved changes in the editor are lost.'
        : ''
    }\n\nWhat went wrong is in daemon.log in ${logs}.`,
  };
}

/** The dialog when the background service could not be started again. */
export function restartFailure(err: unknown, logs: string): string {
  return `${errorMessage(err)}\n\nYour flights are stopped. Start FlightDirector again to resume them. daemon.log in ${logs} says more.`;
}
