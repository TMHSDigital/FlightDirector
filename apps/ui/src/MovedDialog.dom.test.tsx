// @vitest-environment jsdom
import type { FlightInfo, MovedBackStatus, MovedLook, MovedStatus } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MovedDialog } from './MovedDialog';
import { click, find, render } from './testDom';

const sha = (c: string) => c.repeat(40);
const look = {
  seal: 'f'.repeat(64),
  handoff: 'Go on.[U+202E]',
  claudeFiles: ['.claude/settings.json'],
  backTo: [],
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

const backStatus = (more: Partial<MovedBackStatus>): MovedBackStatus => ({
  id: 'b',
  state: 'done',
  phase: null,
  percent: null,
  path: 'D:\\work\\shop',
  added: {
    branches: [
      { name: 'main', made: 'moved-back-2026-01-02/main', is: 'ahead', ahead: 2, behind: 0 },
      { name: 'side', made: null, is: 'same', ahead: 0, behind: 0 },
    ],
    uncommitted: 'moved-back-2026-01-02-uncommitted',
    stashes: [],
    leftOut: [],
  },
  plan: {
    state: 'as read',
    why: null,
    branch: 'main',
    files: [{ path: 'a.txt', how: 'changed' }],
    changed: 1,
    keeps: true,
    add: ['notes/new.md'],
    same: 0,
    differ: ['.env'],
    notAdded: [],
    runs: ['.husky/pre-commit'],
    more: { add: 0, differ: 0, notAdded: 0 },
  },
  switched: null,
  error: null,
  ...more,
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement;
const setup = async (
  then: Partial<MovedStatus>,
  backTo: string[] = [],
  back: Partial<MovedBackStatus> = {},
) => {
  (window as unknown as { fd: unknown }).fd = {
    pickPackage: vi.fn(async () => 'E:\\stick\\shop.zip'),
    pickFolder: vi.fn(async () => 'E:\\other place'),
  };
  const api = {
    lookMoved: vi.fn(async () => ({ ...look, backTo })),
    bringBack: vi.fn(async () => backStatus({ state: 'running', added: null, plan: null })),
    backStatus: vi.fn(async () => backStatus(back)),
    backAgain: vi.fn(async () => backStatus({})),
    backSwitch: vi.fn(async () =>
      backStatus({
        switched: { kept: 'k', checks: [{ ok: true, text: 'On main' }], notes: ['Kept on k.'] },
      }),
    ),
    closeBack: vi.fn(async () => backStatus({ state: 'cancelled', added: null, plan: null })),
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

  it('brings it back as branches, and switches the folder only after a yes (#690)', async () => {
    const { api, onStarted } = await setup({}, ['D:\\work\\shop']);
    // It was packed here, so going back is what is offered first.
    expect((find('#moved-project') as HTMLInputElement).value).toBe('D:\\work\\shop');
    expect(document.querySelector('#moved-parent')).toBeNull();
    await click(button('Bring it back'));
    await settle();
    expect(api.openMoved).not.toHaveBeenCalled();
    expect(api.bringBack).toHaveBeenCalledWith({
      file: 'E:\\stick\\shop.zip',
      seal: look.seal,
      folder: 'D:\\work\\shop',
    });
    const text = document.body.textContent ?? '';
    expect(text).toContain('main: 2 new commits, on moved-back-2026-01-02/main');
    expect(text).toContain('side: the same here');
    expect(text).toContain('Changed: a.txt');
    expect(text).toContain('.husky/pre-commit');
    expect(text).toContain('left as they are here: 1');
    expect(api.backSwitch).not.toHaveBeenCalled();
    expect(find('[role=dialog]').contains(document.activeElement)).toBe(true);
    await click(button('Switch the folder'));
    await settle();
    expect(api.backSwitch).toHaveBeenCalledWith('b', 'as read');
    expect(document.body.textContent).toContain('Kept on k.');
    await click(button('Start flight'));
    await settle();
    expect(api.startMoved).toHaveBeenCalledWith('D:\\work\\shop', 'Go on.[U+202E]');
    expect(onStarted).toHaveBeenCalled();
  });

  it('offers no switch when the folder changed, and looks again when asked (#690)', async () => {
    const plan = backStatus({}).plan;
    const why = 'Files in this folder changed since it was packed.';
    const { api } = await setup({}, ['D:\\work\\shop'], { plan: plan && { ...plan, why } });
    await click(button('Bring it back'));
    await settle();
    expect(document.body.textContent).toContain(why);
    expect(button('Switch the folder')).toBeUndefined();
    await click(button('Look again'));
    await settle();
    expect(button('Switch the folder')).toBeDefined();
    expect(api.backSwitch).not.toHaveBeenCalled();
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
