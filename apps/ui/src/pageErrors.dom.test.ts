// @vitest-environment jsdom
import { MAX_PAGE_ERRORS, type PageError } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportPageError, resetPageErrors, setPageErrorSender } from './pageErrors';

describe('page errors (#463)', () => {
  afterEach(() => {
    resetPageErrors();
    window.location.hash = '';
  });

  it('keeps errors from before the page connected, and sends them once it has', async () => {
    const err = new Error('cannot read x');
    err.stack = 'Error: cannot read x\n    at Board (board.tsx:1:2)\n    at App (main.tsx:3:4)';
    reportPageError('render', err, '\n    at Tile (Tile.tsx)\n    at Board (Board.tsx)');
    const sent: PageError[][] = [];
    setPageErrorSender(async (errors) => {
      sent.push(errors);
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual([
      {
        proc: 'renderer',
        kind: 'render',
        message: 'Error: cannot read x',
        stack:
          '    at Board (board.tsx:1:2)\n    at App (main.tsx:3:4)\n    at Tile (Tile.tsx)\n    at Board (Board.tsx)',
      },
    ]);
  });

  it('reports each error once, at most MAX_PAGE_ERRORS, and names a pop-out', async () => {
    window.location.hash = '#popout=f1';
    const sent: PageError[] = [];
    setPageErrorSender(async (errors) => {
      sent.push(...errors);
    });
    reportPageError('unhandled rejection', 'gone');
    reportPageError('unhandled rejection', 'gone');
    for (let i = 0; i < MAX_PAGE_ERRORS + 5; i++) reportPageError('error', `e${i}`);
    await vi.waitFor(() => expect(sent).toHaveLength(MAX_PAGE_ERRORS));
    expect(sent[0]).toEqual({ proc: 'popout', kind: 'unhandled rejection', message: 'gone' });
  });

  it('never throws, even when sending fails', async () => {
    setPageErrorSender(() => Promise.reject(new Error('offline')));
    expect(() => reportPageError('error', new Error('x'))).not.toThrow();
  });
});
