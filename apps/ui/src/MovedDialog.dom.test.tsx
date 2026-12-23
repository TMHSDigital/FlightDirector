// @vitest-environment jsdom
import type { FlightInfo, MovedLook, MovedStatus } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MovedDialog } from './MovedDialog';
import { click, find, render } from './testDom';

const sha = (c: string) => c.repeat(40);
const look = {
  seal: 'f'.repeat(64),
  handoff: 'Go on.[U+202E]',
  claudeFiles: ['.claude/settings.json'],
  manifest: {
    project: 'shop',
    name: 'cart',
    origin: 'https://example.com/x/shop.git',
    head: { branch: 'main', sha: sha('a') },
    branches: [
      { name: 'main', sha: sha('a') },
      { name: 'side', sha: sha('b') },
    ],
    stashes: [{ sha: sha('c'), message: 'an \u202eidea' }],
    checkout: { files: 12, bytes: 4096 },
    changes: { files: [{ path: 'a.txt', staged: null, current: null }] },
    files: [{ path: 'notes/plan.md', size: 2048, sha256: 'x', ignored: true }],
    leftOut: ['Ignored files: .env'],
  },
} as unknown as MovedLook;
const status = (more: Partial<MovedStatus>): MovedStatus => ({
  id: 'j',
  state: 'running',
  phase: 'Checking the package',
  percent: 5,
  path: 'D:\\work\\shop',
  checks: [],
  notes: [],
  claudeFiles: [],
  error: null,
  ...more,
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement;
const setup = async (then: Partial<MovedStatus>) => {
  (window as unknown as { fd: unknown }).fd = {
    pickPackage: vi.fn(async () => 'E:\\stick\\shop.zip'),
    pickFolder: vi.fn(async () => 'E:\\other place'),
  };
  const api = {
    lookMoved: vi.fn(async () => look),
    openMoved: vi.fn(async () => status({})),
    movedStatus: vi.fn(async () => status(then)),
    cancelMoved: vi.fn(async () => status({ state: 'cancelled' })),
    startMoved: vi.fn(async () => ({ id: 'new' }) as FlightInfo),
  };
  const onStarted = vi.fn();
  const onClose = vi.fn();
  await render(
    <MovedDialog
      api={api}
      recent={async () => ['D:\\work\\other']}
      onStarted={onStarted}
      onClose={onClose}
    />,
  );
  await click(button('Choose...'));
  await settle();
  return { api, onStarted, onClose };
};
afterEach(() => {
  document.body.innerHTML = '';
});

describe('Open a moved project', () => {
  it('shows what the file holds before anything is written', async () => {
    const { api } = await setup({ state: 'done' });
    const text = document.body.textContent ?? '';
    expect(text).toContain('Origin: https://example.com/x/shop.git');
    expect(text).toContain('side');
    expect(text).toContain('Checked out: 12 files, 4 KB');
    expect(text).toContain('an [U+202E]idea');
    expect(text).toContain('a.txt');
    expect(text).toContain('notes/plan.md (2 KB, git ignores it)');
    expect(text).toContain('Ignored files: .env');
    expect(text).toContain('.claude/settings.json');
    expect((find('textarea') as HTMLTextAreaElement).value).toBe('Go on.[U+202E]');
    expect((find('#moved-parent') as HTMLInputElement).value).toBe('D:\\work');
    expect(api.openMoved).not.toHaveBeenCalled();
    // Still in the dialog for the keyboard, and out of reach of window control.
    expect(find('[role=dialog]').contains(document.activeElement)).toBe(true);
    expect(find('[role=dialog]').hasAttribute('data-assistant-protected')).toBe(true);
  });

  it('sets it up, says what matches, and starts a flight only when asked', async () => {
    const { api, onStarted } = await setup({
      state: 'done',
      checks: [
        { ok: true, text: 'On main' },
        { ok: false, text: 'Files that are not as packed: a.txt' },
      ],
      notes: ['origin/main has 1 commit that main does not have.'],
    });
    await click(button('Set it up'));
    await settle();
    expect(api.openMoved).toHaveBeenCalledWith({
      file: 'E:\\stick\\shop.zip',
      seal: look.seal,
      parent: 'D:\\work',
      folder: 'shop',
      useOrigin: true,
    });
    const text = document.body.textContent ?? '';
    expect(text).toContain('Not everything matches the file');
    expect(text).toContain('Differs: Files that are not as packed: a.txt');
    expect(text).toContain('origin/main has 1 commit');
    expect(api.startMoved).not.toHaveBeenCalled();
    await click(button('Start flight'));
    await settle();
    expect(api.startMoved).toHaveBeenCalledWith('D:\\work\\shop', 'Go on.[U+202E]');
    expect(onStarted).toHaveBeenCalledWith({ id: 'new' });
  });

  it('says why it failed and can be tried again, and stops when asked', async () => {
    const { api, onClose } = await setup({ state: 'failed', error: 'The package is damaged.' });
    await click(button('Set it up'));
    await settle();
    expect(find('[role=alert]').textContent).toBe('The package is damaged.');
    expect(button('Set it up').disabled).toBe(false);
    api.movedStatus.mockImplementation(async () => status({}));
    await click(button('Set it up'));
    await settle();
    // The button that had the focus is gone: the keyboard stays in the dialog.
    expect(find('[role=dialog]').contains(document.activeElement)).toBe(true);
    // Nothing closes over a running setup.
    find('[role=dialog]').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(onClose).not.toHaveBeenCalled();
    await click(button('Stop'));
    await settle();
    expect(document.body.textContent).toContain('Stopped. The new folder was removed.');
  });
});
