import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  LaunchesState,
  LayoutsState,
  MAX_FLIGHT_ORDER,
  MAX_MISSION_TEMPLATES,
  MAX_SAVED_LAUNCHES,
  MAX_SAVED_LAYOUTS,
  Settings,
} from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadText } from './json-file.js';
import {
  JsonStore,
  LaunchStore,
  LayoutStore,
  SettingsStore,
  salvageLaunches,
  salvageLayouts,
  salvageSettings,
} from './layouts.js';

const layout = { grid: { root: {} }, panels: {} };
let dir: string;

beforeEach(async () => {
  // A path with a space, like a real userData folder under a Windows profile.
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd layouts '));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('LayoutStore', () => {
  it('starts empty when there is no file', async () => {
    const store = new LayoutStore(path.join(dir, 'layouts.json'));
    expect(await store.get()).toEqual({ last: null, saved: [] });
  });

  it('round-trips through the file', async () => {
    const file = path.join(dir, 'layouts.json');
    const state = { last: layout, saved: [{ name: 'Four up', layout }] };
    await new LayoutStore(file).put(state);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(state);
    expect(await new LayoutStore(file).get()).toEqual(state);
  });

  it('reads a file saved with a UTF-8 BOM instead of setting it aside', async () => {
    const file = path.join(dir, 'layouts.json');
    const state = { last: layout, saved: [] };
    await writeFile(file, `\uFEFF${JSON.stringify(state)}`);
    expect(await new LayoutStore(file).get()).toEqual(state);
    expect(await readdir(dir)).toEqual(['layouts.json']);
  });

  it('treats a corrupt or invalid file as empty, keeping the original aside', async () => {
    const file = path.join(dir, 'layouts.json');
    await writeFile(file, '{ not json');
    expect(await new LayoutStore(file).get()).toEqual({ last: null, saved: [] });
    await writeFile(file, JSON.stringify({ last: 5 }));
    expect(await new LayoutStore(file).get()).toEqual({ last: null, saved: [] });
    const aside = (await readdir(dir)).filter((f) => f.startsWith('layouts.corrupt-'));
    expect(aside).toHaveLength(2);
    const kept = await Promise.all(aside.map((f) => readFile(path.join(dir, f), 'utf8')));
    expect(kept.sort()).toEqual([JSON.stringify({ last: 5 }), '{ not json'].sort());
  });

  it('answers every reader of a corrupt file when several read it at once', async () => {
    // Settings are read by several requests as the app opens. The first reader moves the file
    // aside; the others then find nothing to move, which is no reason to fail.
    const file = path.join(dir, 'layouts.json');
    const empty = { last: null, saved: [] };
    for (const text of ['{ not json', JSON.stringify({ last: 5 })]) {
      await writeFile(file, text);
      const store = new LayoutStore(file);
      expect(await Promise.all([store.get(), store.get(), store.get()])).toEqual([
        empty,
        empty,
        empty,
      ]);
    }
    const aside = (await readdir(dir)).filter((f) => f.startsWith('layouts.corrupt-'));
    const kept = await Promise.all(aside.map((f) => readFile(path.join(dir, f), 'utf8')));
    expect(kept).toContain('{ not json');
    expect(kept).toContain(JSON.stringify({ last: 5 }));
  });

  it('keeps the valid saved layouts when one is invalid', async () => {
    const file = path.join(dir, 'layouts.json');
    const good = { name: 'Four up', layout };
    await writeFile(file, JSON.stringify({ last: layout, saved: [good, { name: 7 }] }));
    const expected = { last: layout, saved: [good] };
    expect(await new LayoutStore(file).get()).toEqual(expected);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(expected);
  });

  it('keeps state in memory when it has no file', async () => {
    const store = new LayoutStore(null);
    const state = { last: layout, saved: [] };
    await store.put(state);
    expect(await store.get()).toEqual(state);
  });
});

describe('LaunchStore', () => {
  it('keeps the valid launches when one is invalid, and the original aside', async () => {
    const file = path.join(dir, 'launches.json');
    const good = { name: 'Morning', flights: [{ name: 'api', repoPath: 'C:\\Code\\My App' }] };
    const bad = {
      name: 'Bad',
      flights: [{ name: 'x', repoPath: 'C:\\x', claudeArgs: ['--verbose', 'x'] }],
    };
    const original = JSON.stringify({ launches: [good, bad] });
    await writeFile(file, original);
    expect(await new LaunchStore(file).get()).toEqual({ launches: [good] });
    const aside = (await readdir(dir)).filter((f) => f.startsWith('launches.corrupt-'));
    expect(aside).toHaveLength(1);
    expect(await readFile(path.join(dir, aside[0] as string), 'utf8')).toBe(original);
  });
});

describe('SettingsStore', () => {
  it('keeps the valid settings when one is invalid, and the original aside', async () => {
    const file = path.join(dir, 'settings.json');
    const original = JSON.stringify({
      hotkeys: { nextFlight: 'Ctrl+Alt+N' },
      worktreeRoot: 'D:\\My Flights',
      toastOnDone: true,
      terminalFontSize: 400,
      directorInstructions: 'Run the tests before landing.',
    });
    await writeFile(file, original);
    const expected = {
      hotkeys: { nextFlight: 'Ctrl+Alt+N' },
      worktreeRoot: 'D:\\My Flights',
      toastOnDone: true,
      directorInstructions: 'Run the tests before landing.',
    };
    expect(await new SettingsStore(file).get()).toEqual(expected);
    // What was recovered is saved in its place, so the next read finds a valid file.
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(expected);
    const aside = (await readdir(dir)).filter((f) => f.startsWith('settings.corrupt-'));
    expect(aside).toHaveLength(1);
    expect(await readFile(path.join(dir, aside[0] as string), 'utf8')).toBe(original);
  });
});

describe('SettingsStore holds only what was written (#478)', () => {
  it('keeps the settings it had when a save fails', async () => {
    const file = path.join(dir, 'held settings.json');
    await writeFile(file, JSON.stringify({ toastOnDone: true }));
    const store = new SettingsStore(file);
    expect(await store.get()).toEqual({ toastOnDone: true });
    // The file's place is taken by a folder: the save cannot replace it.
    await rm(file);
    await mkdir(file);
    await expect(store.put({ toastOnDone: false })).rejects.toThrow();
    expect(await store.get()).toEqual({ toastOnDone: true });
    await rm(file, { recursive: true });
  });

  it('reads the file once for first reads that come together', async () => {
    const file = path.join(dir, 'once settings.json');
    await writeFile(file, JSON.stringify({ toastOnDone: true }));
    const store = new SettingsStore(file);
    const read = vi.spyOn(JsonStore.prototype, 'get');
    const [a, b] = await Promise.all([store.get(), store.get()]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    read.mockRestore();
  });
});

describe('salvage', () => {
  it('keeps the valid entries of a list inside a setting, the hands-off folders too (#586)', () => {
    const out = salvageSettings({
      assistant: {
        handsOff: ['D:\\work\\private', 'not absolute', 'E:\\secret'],
        quickActions: [
          { name: 'a', prompt: 'p' },
          { name: 'b', prompt: 'p', group: 'No Such Group' },
        ],
        model: 'opus',
      },
    });
    expect(out.assistant?.handsOff).toEqual(['D:\\work\\private', 'E:\\secret']);
    expect(out.assistant?.quickActions).toEqual([{ name: 'a', prompt: 'p' }]);
    expect(out.assistant?.model).toBe('opus');
  });

  it('keeps the valid entries of a setting that holds several', () => {
    const template = (name: string) => ({ name, goal: 'Do it.' });
    const out = salvageSettings({
      hotkeys: { nextFlight: 'Ctrl+Alt+N', quit: 'not a binding!', noSuchAction: 'F2' },
      worktreeRoot: 'relative\\path',
      toastOnDone: 'yes',
      terminalFontSize: 14,
      missionDefaults: { cap: 99, mode: 'auto', model: 7 },
      missionTemplates: [
        template('Audit'),
        { name: '', goal: 'x' },
        'nope',
        ...Array.from({ length: MAX_MISSION_TEMPLATES + 5 }, (_, i) => template(`T${i}`)),
      ],
      hiddenMissionTemplates: 'all',
      somethingElse: 1,
    });
    expect(out).toEqual({
      hotkeys: { nextFlight: 'Ctrl+Alt+N' },
      terminalFontSize: 14,
      missionDefaults: { mode: 'auto' },
      missionTemplates: [
        template('Audit'),
        ...Array.from({ length: MAX_MISSION_TEMPLATES - 1 }, (_, i) => template(`T${i}`)),
      ],
    });
    expect(Settings.safeParse(out).success).toBe(true);
  });

  it('reads settings that are not an object, or hold nothing valid, as unset', () => {
    expect(salvageSettings([1, 2])).toEqual({});
    expect(salvageSettings('x')).toEqual({});
    expect(salvageSettings({ hotkeys: { quit: 5 }, missionTemplates: [3] })).toEqual({});
  });

  it('keeps at most the schema cap of layouts, the first of each name, case kept apart', () => {
    const saved = [
      { name: 'Work', layout },
      { name: 'Work', layout: { other: true } },
      { name: 'work', layout },
      ...Array.from({ length: MAX_SAVED_LAYOUTS + 5 }, (_, i) => ({ name: `L${i}`, layout })),
    ];
    const out = salvageLayouts({ last: 'not a layout', saved });
    expect(out.saved).toHaveLength(MAX_SAVED_LAYOUTS);
    expect(out.saved.slice(0, 2)).toEqual([
      { name: 'Work', layout },
      { name: 'work', layout },
    ]);
    expect(LayoutsState.safeParse(out).success).toBe(true);
  });

  it('keeps every field of a valid layouts.json, so a new field is never dropped (#480)', () => {
    const full: Required<LayoutsState> = {
      last: null,
      gitPanel: { open: true, width: 400, view: 'files' },
      sidebar: { width: 300, collapsed: false },
      recentOpen: false,
      savedLaunchesOpen: false,
      missionHistoryOpen: true,
      missionsCollapsed: { '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b': true },
      flightSort: 'status',
      flightOrder: ['f1', 'f2'],
      endedOpen: false,
      diffSideBySide: false,
      diffHideUnchanged: true,
      assistantNoted: true,
      settingsPage: 'rules',
      sectionSizes: { gitChanges: 200, sidebarSections: 120 },
      saved: [{ name: 'Work', layout }],
    };
    expect(LayoutsState.safeParse(full).success).toBe(true);
    // A key added to LayoutsState must be added here too, and then to salvageLayouts.
    expect(Object.keys(full).sort()).toEqual(Object.keys(LayoutsState.shape).sort());
    expect(salvageLayouts(full)).toEqual(full);
    // One height out of range goes alone.
    expect(
      salvageLayouts({ saved: [], sectionSizes: { gitChanges: 200, gitCommits: 9 } }).sectionSizes,
    ).toEqual({ gitChanges: 200 });
  });

  it("keeps the Recent section's open state, and drops one that is not a boolean", () => {
    expect(salvageLayouts({ saved: 'x', recentOpen: false }).recentOpen).toBe(false);
    expect(salvageLayouts({ saved: 'x', recentOpen: 'no' })).not.toHaveProperty('recentOpen');
  });

  it("keeps the Mission history section's open state the same way", () => {
    expect(salvageLayouts({ saved: 'x', missionHistoryOpen: true }).missionHistoryOpen).toBe(true);
    expect(salvageLayouts({ saved: 'x', missionHistoryOpen: 1 })).not.toHaveProperty(
      'missionHistoryOpen',
    );
  });

  it("keeps the sidebar's width and collapsed state, and drops one that is not valid", () => {
    const sidebar = { width: 300, collapsed: true };
    expect(salvageLayouts({ saved: 'x', sidebar }).sidebar).toEqual(sidebar);
    expect(
      salvageLayouts({ saved: 'x', sidebar: { width: 10, collapsed: false } }),
    ).not.toHaveProperty('sidebar');
  });

  it("keeps the Saved launches section's open state, and drops one that is not a boolean", () => {
    expect(salvageLayouts({ saved: 'x', savedLaunchesOpen: false }).savedLaunchesOpen).toBe(false);
    expect(salvageLayouts({ saved: 'x', savedLaunchesOpen: 1 })).not.toHaveProperty(
      'savedLaunchesOpen',
    );
  });

  it("keeps the flight list's sort and its Ended group's open state, when valid", () => {
    const out = salvageLayouts({ saved: 'x', flightSort: 'status', endedOpen: false });
    expect(out.flightSort).toBe('status');
    expect(out.endedOpen).toBe(false);
    const bad = salvageLayouts({ saved: 'x', flightSort: 'name', endedOpen: 'no' });
    expect(bad).not.toHaveProperty('flightSort');
    expect(bad).not.toHaveProperty('endedOpen');
  });

  it('keeps the diff view, and drops one that is not a boolean', () => {
    const out = salvageLayouts({ saved: 'x', diffSideBySide: false, diffHideUnchanged: true });
    expect(out.diffSideBySide).toBe(false);
    expect(out.diffHideUnchanged).toBe(true);
    const bad = salvageLayouts({ saved: 'x', diffSideBySide: 'no', diffHideUnchanged: 1 });
    expect(bad).not.toHaveProperty('diffSideBySide');
    expect(bad).not.toHaveProperty('diffHideUnchanged');
  });

  it("keeps the flight list's dragged order: valid ids, each once, up to the cap", () => {
    const out = salvageLayouts({ saved: 'x', flightOrder: ['b', 'a', 7, 'b', 'no/slash', 'c'] });
    expect(out.flightOrder).toEqual(['b', 'a', 'c']);
    const many = Array.from({ length: MAX_FLIGHT_ORDER + 3 }, (_, i) => `f${i}`);
    expect(salvageLayouts({ saved: 'x', flightOrder: many }).flightOrder).toHaveLength(
      MAX_FLIGHT_ORDER,
    );
    expect(salvageLayouts({ saved: 'x', flightOrder: 'a' })).not.toHaveProperty('flightOrder');
    expect(salvageLayouts({ saved: 'x', flightOrder: [] })).not.toHaveProperty('flightOrder');
  });

  it('keeps the missions collapsed in the sidebar, dropping entries that are not valid', () => {
    const id = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
    const out = salvageLayouts({
      saved: 'x',
      missionsCollapsed: {
        [id]: true,
        'not-an-id': true,
        '0b6c1d2e-3f4a-4b5c-8d6e-7f8091a2b3c4': 1,
      },
    });
    expect(out.missionsCollapsed).toEqual({ [id]: true });
    expect(LayoutsState.safeParse(out).success).toBe(true);
    expect(salvageLayouts({ saved: 'x', missionsCollapsed: [true] })).not.toHaveProperty(
      'missionsCollapsed',
    );
  });

  it('keeps at most the schema cap of launches, the first of each name ignoring case', () => {
    const launch = (name: string) => ({ name, flights: [{ name: 'api', repoPath: 'C:\\a' }] });
    const launches = [
      launch('Morning'),
      launch('MORNING'),
      ...Array.from({ length: MAX_SAVED_LAUNCHES + 5 }, (_, i) => launch(`L${i}`)),
    ];
    const out = salvageLaunches({ launches });
    expect(out.launches).toHaveLength(MAX_SAVED_LAUNCHES);
    expect(out.launches.filter((l) => l.name.toLowerCase() === 'morning')).toEqual([
      launch('Morning'),
    ]);
    expect(LaunchesState.safeParse(out).success).toBe(true);
  });
});

describe('JsonStore', () => {
  const busy = () => Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });

  it('refuses a file another process holds, instead of reading it as empty', async () => {
    const file = path.join(dir, 'layouts.json');
    const original = JSON.stringify({ last: layout, saved: [{ name: 'Four up', layout }] });
    await writeFile(file, original);
    const held: ReadText = () => Promise.reject(busy());
    const empty = { last: null, saved: [] };
    await expect(new JsonStore(file, LayoutsState, empty, undefined, held).get()).rejects.toThrow(
      /layouts\.json could not be read/,
    );
    expect(await readFile(file, 'utf8')).toBe(original);
  });

  it('reads a file again once it is released', async () => {
    const file = path.join(dir, 'layouts.json');
    const state = { last: layout, saved: [] };
    await writeFile(file, JSON.stringify(state));
    let tries = 0;
    const releasedLater: ReadText = (f) =>
      ++tries < 3 ? Promise.reject(busy()) : readFile(f, 'utf8');
    const store = new JsonStore(
      file,
      LayoutsState,
      { last: null, saved: [] },
      undefined,
      releasedLater,
    );
    expect(await store.get()).toEqual(state);
  });
});
