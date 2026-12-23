// @vitest-environment jsdom
import type { FlightInfo, MoveDraft, MoveRequest, MoveStatus } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoveDialog } from './MoveDialog';
import { confirmMoved } from './moved';
import { useBoard } from './store';
import { click, find, render } from './testDom';

const flight = {
  id: 'a',
  name: 'cart',
  cwd: 'C:\\shop',
  status: 'working',
  exit: null,
  worktree: null,
} as FlightInfo;

const item = (path: string, more = {}) => ({
  path,
  files: 1,
  size: 2048,
  secret: false,
  cache: false,
  tooBig: false,
  ...more,
});
const draft: MoveDraft = {
  state: 's1',
  root: 'C:\\work\\shop',
  project: 'shop',
  file: 'shop-move.zip',
  origin: null,
  branch: 'main',
  head: 'a'.repeat(40),
  unpushed: 2,
  branches: [
    { name: 'side', sha: 'b'.repeat(40), unpushed: 1 },
    { name: 'old', sha: 'c'.repeat(40), unpushed: 0 },
  ],
  stashes: [
    { sha: 'd'.repeat(40), message: 'idea', secret: false },
    { sha: 'e'.repeat(40), message: 'keys', secret: true },
  ],
  changes: [{ path: 'a.txt', secret: false }],
  committedSecrets: [],
  changed: 1,
  changesProblem: null,
  untracked: [item('new.txt'), item('.env.local', { secret: true })],
  ignored: [item('notes/'), item('node_modules/', { cache: true, files: 900 })],
  leftOut: ['Submodules: lib/sub'],
  running: ['beside it'],
  handoff: 'Go on.',
};
const status = (more: Partial<MoveStatus>): MoveStatus => ({
  id: 'j',
  state: 'running',
  phase: 'Packing the commits',
  percent: null,
  path: 'C:\\work\\shop-move.zip',
  size: null,
  sha256: null,
  leftOut: [],
  error: null,
  ...more,
});

const setup = async (then: Partial<MoveStatus>) => {
  useBoard.setState({ flights: [flight] });
  const api = {
    moveDraft: vi.fn(async () => draft),
    move: vi.fn(async (_id: string, _r: MoveRequest) => status({})),
    moveStatus: vi.fn(async () => status(then)),
    cancelMove: vi.fn(async () => status({ state: 'cancelled' })),
  };
  const onClose = vi.fn();
  render(<MoveDialog flight={flight} api={api} onClose={onClose} />);
  await act(async () => {});
  const box = (name: string) =>
    [...document.querySelectorAll('.move-list label')]
      .find((l) => l.querySelector('.move-name')?.textContent === name)
      ?.querySelector('input') as HTMLInputElement;
  return { api, box, onClose, go: () => find<HTMLButtonElement>('button[type=submit]') };
};

afterEach(() => act(() => useBoard.setState({ flights: [] })));

describe('Move to another computer (#687)', () => {
  it('ticks the work, never a secret, an ignored file, or a cache', async () => {
    const { box, go } = await setup({});
    const ticked = (n: string) => box(n).checked;
    expect(['main', 'side', 'idea', '1 changed file', 'new.txt'].every(ticked)).toBe(true);
    expect(['old', 'keys', '.env.local', 'notes/', 'node_modules/'].some(ticked)).toBe(false);
    expect(box('main').disabled).toBe(true);
    expect(go().textContent).toBe('Stop it and pack');
    const text = document.body.textContent ?? '';
    expect(text).toContain('Submodules: lib/sub');
    expect(text).toContain('Still at work in this project: beside it');
    expect(text).not.toContain('may hold a password');
    click(box('.env.local'));
    expect(document.body.textContent).toContain('may hold a password or key');
  });

  it('packs what is ticked, then says where the file is and what is not in it', async () => {
    const { api, box, go } = await setup({
      state: 'done',
      size: 4096,
      sha256: 'f'.repeat(64),
      leftOut: ['Branches: old'],
    });
    click(box('notes/'));
    click(box('side'));
    await act(async () => click(go()));
    expect(api.move).toHaveBeenCalledWith('a', {
      state: 's1',
      parent: 'C:\\work',
      file: 'shop-move.zip',
      handoff: 'Go on.',
      branches: [],
      stashes: ['d'.repeat(40)],
      changes: true,
      items: ['new.txt', 'notes/'],
    });
    const text = document.body.textContent ?? '';
    expect(text).toContain('C:\\work\\shop-move.zip');
    expect(text).toContain('not encrypted');
    expect(text).toContain('Branches: old');
    expect(document.activeElement).toBe(find('.move'));
  });

  it('looks again after a failure, keeping what was picked', async () => {
    const { api, box, go } = await setup({ state: 'failed', error: 'The project changed.' });
    click(box('notes/'));
    await act(async () => click(go()));
    expect(document.body.textContent).toContain('The project changed.');
    expect(api.moveDraft).toHaveBeenCalledTimes(2);
    expect(box('notes/').checked).toBe(true);
    expect(go().disabled).toBe(false);
  });

  it('can be stopped while it packs, and is not closed by Escape meanwhile', async () => {
    const { api, go, onClose } = await setup({});
    await act(async () => click(go()));
    find('.move').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();
    const stop = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Stop packing',
    );
    await act(async () => click(stop as HTMLElement));
    expect(api.cancelMove).toHaveBeenCalledWith('j');
    expect(document.body.textContent).toContain('The unfinished file was removed');
  });

  it('asks before a moved flight goes on here', () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(confirmMoved({})).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(confirmMoved({ moved: { at: 1, file: 'x.zip' } })).toBe(false);
    ask.mockRestore();
  });
});
