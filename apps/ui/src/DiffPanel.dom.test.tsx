// @vitest-environment jsdom
import type { LayoutsState } from '@fd/shared';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DiffPanel, { oneSided } from './DiffPanel';
import type { GitApi } from './GitPanel';
import { useBoard } from './store';
import { click, render } from './testDom';

// Monaco cannot run in jsdom, so the diff editor is a fake that records the options it is
// created and updated with (#445).
const fake = vi.hoisted(() => {
  const updateOptions = vi.fn();
  const created: { options?: Record<string, unknown> } = {};
  let model: unknown = null;
  const textModel = (text: string) => ({
    getValue: () => text,
    setValue: () => {},
    dispose: () => {},
  });
  const monaco = {
    editor: {
      createDiffEditor: (_el: unknown, options: Record<string, unknown>) => {
        created.options = options;
        return {
          updateOptions,
          getModifiedEditor: () => ({
            onDidChangeCursorSelection: () => ({ dispose: () => {} }),
            getModel: () => null,
          }),
          getModel: () => model,
          setModel: (next: unknown) => {
            model = next;
          },
          dispose: () => {},
        };
      },
      createModel: (text: string) => textModel(text),
    },
  };
  return { updateOptions, created, monaco };
});
vi.mock('./monaco', () => ({ monaco: fake.monaco, languageFor: () => 'plaintext' }));

const git = {
  diff: vi.fn(async () => ({ original: { text: 'a\n' }, modified: { text: 'b\n' } })),
} as unknown as GitApi;

const patchLayouts = vi.fn<(patch: Partial<LayoutsState>) => void>();

function show(layouts: LayoutsState = { last: null, saved: [] }, showViewBar = true) {
  useBoard.setState({
    layouts,
    patchLayouts: (patch) => {
      patchLayouts(patch);
      useBoard.setState((s) => ({ layouts: { ...s.layouts, ...patch } }));
    },
  });
  const view = render(
    <DiffPanel
      git={git}
      params={{ flightId: 'f1', spec: { kind: 'unstaged', path: 'a.ts' } }}
      visible={true}
      {...(showViewBar ? {} : { showViewBar: false })}
    />,
  );
  const button = (text: string) =>
    [...view.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  return { ...view, button };
}

describe('oneSided (#764)', () => {
  const text = (original: string, modified: string) => ({
    original: { text: original },
    modified: { text: modified },
  });
  it('is a new file with added lines only, and a deleted one with removed lines only', () => {
    expect(oneSided(text('', 'a\n'))).toEqual({ side: 'added', text: 'a\n' });
    expect(oneSided(text('a\n', ''))).toEqual({ side: 'removed', text: 'a\n' });
  });
  it('is none of a changed file, an empty one, or one that is not text', () => {
    expect(oneSided(text('a\n', 'b\n'))).toBeNull();
    expect(oneSided(text('', ''))).toBeNull();
    expect(oneSided({ original: { text: '' }, modified: { binary: true } })).toBeNull();
  });
});

describe('DiffPanel diff view', () => {
  beforeEach(() => {
    patchLayouts.mockClear();
    fake.updateOptions.mockClear();
    fake.created.options = undefined;
    useBoard.setState({ layouts: { last: null, saved: [] }, gitTicks: {} });
  });

  it('opens side by side with every line, as before, until the view is changed', async () => {
    const { button } = show();
    await act(async () => {});
    expect(fake.created.options?.renderSideBySide).toBe(true);
    expect(fake.created.options?.hideUnchangedRegions).toEqual({ enabled: false });
    expect(button('Side by side')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('Inline')?.getAttribute('aria-pressed')).toBe('false');
    expect(button('Hide unchanged')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('opens as the saved view says, and saves a change to it', async () => {
    const { button } = show({
      last: null,
      saved: [],
      diffSideBySide: false,
      diffHideUnchanged: true,
    });
    await act(async () => {});
    expect(fake.created.options?.renderSideBySide).toBe(false);
    expect(fake.created.options?.hideUnchangedRegions).toEqual({ enabled: true });
    expect(button('Inline')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('Hide unchanged')?.getAttribute('aria-pressed')).toBe('true');

    click(button('Hide unchanged') as HTMLElement);
    expect(patchLayouts).toHaveBeenCalledExactlyOnceWith({ diffHideUnchanged: false });
    // The saved view applies live, as the font size does.
    expect(fake.updateOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        renderSideBySide: false,
        hideUnchangedRegions: { enabled: false },
      }),
    );
  });

  it('saves going inline, and applies it live', async () => {
    const { button } = show();
    await act(async () => {});
    click(button('Inline') as HTMLElement);
    expect(patchLayouts).toHaveBeenCalledExactlyOnceWith({ diffSideBySide: false });
    expect(fake.updateOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        renderSideBySide: false,
        hideUnchangedRegions: { enabled: false },
      }),
    );
    click(button('Side by side') as HTMLElement);
    expect(patchLayouts).toHaveBeenLastCalledWith({ diffSideBySide: true });
    expect(fake.updateOptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ renderSideBySide: true }),
    );
  });

  it('shows Inline as pressed where the tile is too narrow for side by side (#676)', async () => {
    let report: () => void = () => {};
    const before = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        report = cb;
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    try {
      const { button } = show();
      await act(async () => report());
      expect(button('Inline')?.getAttribute('aria-pressed')).toBe('true');
      expect(button('Side by side')?.getAttribute('aria-pressed')).toBe('false');
      expect(button('Side by side')?.title).toMatch(/too narrow/);
      // The choice is still side by side, as Monaco draws it in a wider tile.
      expect(fake.created.options).toMatchObject({
        renderSideBySide: true,
        renderSideBySideInlineBreakpoint: 900,
      });
      width.mockReturnValue(1200);
      await act(async () => report());
      expect(button('Side by side')?.getAttribute('aria-pressed')).toBe('true');
    } finally {
      width.mockRestore();
      globalThis.ResizeObserver = before;
    }
  });

  it('leaves the toggles off where the bar is off (inside Review)', async () => {
    const { host, button } = show({ last: null, saved: [] }, false);
    await act(async () => {});
    expect(button('Inline')).toBeUndefined();
    expect(button('Hide unchanged')).toBeUndefined();
    expect(host.querySelector('.editor-bar')).toBeNull();
  });
});

describe('DiffPanel refetching', () => {
  it('refetches a branch diff when its base moves, though the head did not', async () => {
    useBoard.setState({ layouts: { last: null, saved: [] }, gitTicks: {} });
    const diff = vi.fn(async () => ({ original: { text: 'a\n' }, modified: { text: 'b\n' } }));
    const api = { diff } as unknown as GitApi;
    const panel = (base: string) => (
      <DiffPanel
        git={api}
        params={{ flightId: 'f1', spec: { kind: 'branch', base, path: 'a.ts' } }}
        visible={true}
        refreshKey="head1"
        showViewBar={false}
      />
    );
    const view = render(panel('base1'));
    await act(async () => {});
    view.rerender(panel('base1'));
    await act(async () => {});
    expect(diff).toHaveBeenCalledTimes(1);
    view.rerender(panel('base2'));
    await act(async () => {});
    expect(diff).toHaveBeenCalledTimes(2);
    expect(diff).toHaveBeenLastCalledWith('f1', { kind: 'branch', base: 'base2', path: 'a.ts' });
  });
});
