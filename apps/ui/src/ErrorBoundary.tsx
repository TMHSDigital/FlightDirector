import { Component, type ReactNode } from 'react';

/**
 * A window whose drawing failed (#463): instead of a blank window, what failed and Reload. The
 * error itself goes to daemon.log through the root's onCaughtError (main.tsx, pageErrors.ts).
 * The flights run in the daemon, so reloading the window loses nothing of theirs.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="app-status" role="alert">
        <h1>This window could not be drawn</h1>
        <p>{error.message}</p>
        <p>
          Your flights keep running. Reload draws the window again; unsaved changes in the editor
          are lost. The details are in daemon.log (Settings, Logs, Open logs folder).
        </p>
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
