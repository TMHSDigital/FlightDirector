import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { logMainErrors, mainErrorLine } from './main-errors.js';

describe('mainErrorLine (#461)', () => {
  it('names what failed, with the first lines of a stack or the message', () => {
    const err = new Error('boom');
    err.stack = ['Error: boom', ...Array.from({ length: 10 }, (_, i) => `    at f${i}`)].join('\n');
    const line = mainErrorLine('could not start VS Code', err);
    expect(line.startsWith('main: could not start VS Code: Error: boom\n    at f0')).toBe(true);
    expect(line).toContain('at f4');
    expect(line).not.toContain('at f5');
    expect(line.endsWith('\n')).toBe(true);
    expect(mainErrorLine('tailscale serve on failed', 'not logged in')).toBe(
      'main: tailscale serve on failed: not logged in\n',
    );
    expect(mainErrorLine('gpu process gone (crashed)')).toBe('main: gpu process gone (crashed)\n');
  });
});

describe('logMainErrors (#461)', () => {
  it('writes an uncaught exception and an unhandled rejection, and carries on', () => {
    const source = new EventEmitter();
    const lines: string[] = [];
    logMainErrors(source, (text) => lines.push(text));
    source.emit('uncaughtException', new Error('one'));
    source.emit('unhandledRejection', 'two');
    expect(lines[0]).toMatch(/^main: uncaught exception: Error: one/);
    expect(lines[1]).toBe('main: unhandled rejection: two\n');
  });

  it('never throws, even when writing fails', () => {
    const source = new EventEmitter();
    logMainErrors(source, () => {
      throw new Error('disk full');
    });
    expect(() => source.emit('uncaughtException', new Error('x'))).not.toThrow();
  });
});
