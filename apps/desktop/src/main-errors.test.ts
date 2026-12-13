import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { logMainErrors, mainErrorLine, watchWindow } from './main-errors.js';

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

describe('watchWindow (#463)', () => {
  it("says when a window's page did not load, its preload failed, or it stopped responding", () => {
    const page = new EventEmitter();
    const lines: string[] = [];
    watchWindow(page as never, 'pop-out', (text) => lines.push(text));
    page.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///x/index.html#popout=a', true);
    // A frame inside the page is not the page.
    page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://x', false);
    page.emit('preload-error', {}, 'preload.cjs', new Error('bad'));
    page.emit('unresponsive');
    page.emit('responsive');
    expect(lines.map((l) => l.split('\n')[0])).toEqual([
      'main: the pop-out did not load (-6 ERR_FILE_NOT_FOUND)',
      "main: the pop-out's preload failed: Error: bad",
      'main: the pop-out stopped responding',
      'main: the pop-out responds again',
    ]);
    // Never the page's address.
    expect(lines.join('')).not.toContain('index.html');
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
