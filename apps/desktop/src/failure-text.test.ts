import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { errorMessage, restartFailure, startFailure, stopped } from './failure-text.js';

const logs = path.join('D:', 'FD data', 'logs');

describe('the error dialogs (#655)', () => {
  it('says an error without "Error: " in front', () => {
    expect(errorMessage(new Error('port in use'))).toBe('port in use');
    expect(errorMessage('plain')).toBe('plain');
  });

  it('says what a failed start means for the flights, and where to look', () => {
    const text = startFailure(new Error('port in use'), logs);
    expect(text.startsWith('port in use\n\n')).toBe(true);
    expect(text).toContain('can still be resumed');
    expect(text).toContain(logs);
    expect(text).not.toContain('Error:');
  });

  it('calls the daemon the background service, with no raw log lines', () => {
    const { message, detail } = stopped(logs, true);
    expect(message).toBe("FlightDirector's background service stopped unexpectedly.");
    expect(message).not.toMatch(/daemon/);
    expect(detail).toContain('Restart to resume them.');
    expect(detail).toContain('unsaved changes in the editor are lost');
    expect(detail).toContain(logs);
    expect(stopped(logs, false).detail).not.toContain('unsaved');
  });

  it('says the flights are stopped when a restart fails', () => {
    expect(restartFailure(new Error('spawn failed'), logs)).toMatch(
      /^spawn failed\n\nYour flights are stopped\. Start FlightDirector again/,
    );
  });
});
