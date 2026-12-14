import path from 'node:path';
import {
  FlightId,
  FlightSort,
  GitPanelState,
  LaunchesState,
  LayoutsState,
  launchNameKey,
  layoutNameKey,
  MAX_FLIGHT_ORDER,
  MAX_MISSIONS_COLLAPSED,
  MAX_SAVED_LAUNCHES,
  MAX_SAVED_LAYOUTS,
  SavedLaunch,
  Settings,
  SidebarState,
} from '@fd/shared';
import type { z } from 'zod';
import { JsonFileWriter, keepAside, type ReadText, readIfExists } from './json-file.js';

/**
 * One JSON document in the app's userData folder, validated with a schema. A missing file reads
 * as `empty`. A corrupt or invalid one is kept aside under a new name (see keepAside), since
 * losing it must never stop the daemon and the next save must not overwrite it; whatever
 * `salvage` recovers from it (its valid entries) is used and saved in its place. A file that
 * exists but cannot be read (still held by another process after a few tries) or kept aside makes
 * `get` throw instead, so the UI never gets an empty value to save over it. With no file (tests,
 * a daemon started without FD_DATA_DIR) the document lives in memory only.
 */
export class JsonStore<T> {
  readonly #file: string | null;
  readonly #schema: z.ZodType<T>;
  readonly #empty: T;
  readonly #salvage: (json: unknown) => T;
  readonly #writer: JsonFileWriter | null;
  readonly #read: ReadText | undefined;
  #memory: T;

  constructor(
    file: string | null,
    schema: z.ZodType<T>,
    empty: T,
    salvage: (json: unknown) => T = () => empty,
    read?: ReadText,
  ) {
    this.#file = file;
    this.#schema = schema;
    this.#empty = empty;
    this.#salvage = salvage;
    this.#memory = empty;
    this.#writer = file ? new JsonFileWriter(file) : null;
    this.#read = read;
  }

  async get(): Promise<T> {
    if (!this.#file || !this.#writer) return this.#memory;
    await this.#writer.settled();
    const base = path.basename(this.#file);
    let raw: string | null;
    try {
      raw = await readIfExists(this.#file, this.#read);
    } catch (err) {
      throw new Error(`${base} could not be read: ${err instanceof Error ? err.message : err}`);
    }
    if (raw === null) return this.#empty;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      if (!(await keepAside(this.#file, 'not valid JSON'))) {
        throw new Error(`${base} is not valid JSON and could not be kept aside`);
      }
      return this.#empty;
    }
    const parsed = this.#schema.safeParse(json);
    if (parsed.success) return parsed.data;
    if (!(await keepAside(this.#file, 'it does not match its schema'))) {
      throw new Error(`${base} does not match its schema and could not be kept aside`);
    }
    const salvaged = this.#schema.safeParse(this.#salvage(json));
    if (!salvaged.success) return this.#empty;
    await this.#writer
      .write(salvaged.data)
      .catch((err) => console.error('daemon: saving the recovered file failed:', err));
    return salvaged.data;
  }

  /** Resolves once every queued write has finished (at once for an in-memory store). */
  settled(): Promise<void> {
    return this.#writer?.settled() ?? Promise.resolve();
  }

  put(value: T): Promise<void> {
    if (!this.#writer) {
      this.#memory = value;
      return Promise.resolve();
    }
    return this.#writer.write(value);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whatever is valid in an invalid layouts.json, checking each saved layout on its own. */
export function salvageLayouts(json: unknown): LayoutsState {
  const o = isRecord(json) ? json : {};
  const last = LayoutsState.shape.last.safeParse(o.last);
  const gitPanel = GitPanelState.safeParse(o.gitPanel);
  const sidebar = SidebarState.safeParse(o.sidebar);
  const names = new Set<string>();
  const saved: LayoutsState['saved'] = [];
  for (const entry of Array.isArray(o.saved) ? o.saved : []) {
    const one = LayoutsState.shape.saved.element.safeParse(entry);
    if (!one.success || saved.length >= MAX_SAVED_LAYOUTS) continue;
    const key = layoutNameKey(one.data.name);
    if (names.has(key)) continue;
    names.add(key);
    saved.push(one.data);
  }
  const collapsed = Object.entries(isRecord(o.missionsCollapsed) ? o.missionsCollapsed : {})
    .filter(
      (e): e is [string, boolean] =>
        LayoutsState.shape.missionsCollapsed.safeParse({ [e[0]]: e[1] }).success,
    )
    .slice(-MAX_MISSIONS_COLLAPSED);
  const flightSort = FlightSort.safeParse(o.flightSort);
  const flightOrder = [
    ...new Set(
      (Array.isArray(o.flightOrder) ? o.flightOrder : []).filter(
        (id): id is string => FlightId.safeParse(id).success,
      ),
    ),
  ].slice(0, MAX_FLIGHT_ORDER);
  // Each height on its own: one out of range does not take the others with it (#480).
  const sizes = Object.entries(isRecord(o.sectionSizes) ? o.sectionSizes : {}).filter(
    ([key, value]) => LayoutsState.shape.sectionSizes.safeParse({ [key]: value }).success,
  );
  return {
    last: last.success ? last.data : null,
    ...(gitPanel.success ? { gitPanel: gitPanel.data } : {}),
    ...(sidebar.success ? { sidebar: sidebar.data } : {}),
    ...(typeof o.recentOpen === 'boolean' ? { recentOpen: o.recentOpen } : {}),
    ...(typeof o.savedLaunchesOpen === 'boolean' ? { savedLaunchesOpen: o.savedLaunchesOpen } : {}),
    ...(typeof o.missionHistoryOpen === 'boolean'
      ? { missionHistoryOpen: o.missionHistoryOpen }
      : {}),
    ...(collapsed.length ? { missionsCollapsed: Object.fromEntries(collapsed) } : {}),
    ...(flightSort.success ? { flightSort: flightSort.data } : {}),
    ...(flightOrder.length ? { flightOrder } : {}),
    ...(typeof o.endedOpen === 'boolean' ? { endedOpen: o.endedOpen } : {}),
    ...(typeof o.diffSideBySide === 'boolean' ? { diffSideBySide: o.diffSideBySide } : {}),
    ...(typeof o.diffHideUnchanged === 'boolean' ? { diffHideUnchanged: o.diffHideUnchanged } : {}),
    ...(typeof o.assistantNoted === 'boolean' ? { assistantNoted: o.assistantNoted } : {}),
    ...(sizes.length ? { sectionSizes: Object.fromEntries(sizes) } : {}),
    saved,
  };
}

/** Whatever is valid in an invalid launches.json, checking each saved launch on its own. */
export function salvageLaunches(json: unknown): LaunchesState {
  const list = isRecord(json) && Array.isArray(json.launches) ? json.launches : [];
  const names = new Set<string>();
  const launches: SavedLaunch[] = [];
  for (const entry of list) {
    const one = SavedLaunch.safeParse(entry);
    if (!one.success || launches.length >= MAX_SAVED_LAUNCHES) continue;
    const key = launchNameKey(one.data.name);
    if (names.has(key)) continue;
    names.add(key);
    launches.push(one.data);
  }
  return { launches };
}

/**
 * Whatever is valid in an invalid settings.json, checking each setting on its own. A setting that
 * holds several (hotkeys, mission defaults, templates) keeps its valid entries, an array up to its
 * cap; anything else that does not match is dropped, which reads as unset.
 */
export function salvageSettings(json: unknown): Settings {
  const o = isRecord(json) ? json : {};
  const out: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(Settings.shape)) {
    const value = o[key];
    if (value === undefined) continue;
    const ok = (v: unknown) => schema.safeParse(v).success;
    if (ok(value)) {
      out[key] = value;
    } else if (Array.isArray(value)) {
      const kept: unknown[] = [];
      for (const entry of value) if (ok([...kept, entry])) kept.push(entry);
      if (kept.length) out[key] = kept;
    } else if (isRecord(value)) {
      const kept = Object.entries(value).filter(([k, v]) => ok({ [k]: v }));
      if (kept.length) out[key] = Object.fromEntries(kept);
    }
  }
  const parsed = Settings.safeParse(out);
  return parsed.success ? parsed.data : {};
}

/** layouts.json: the last board, saved layouts, and the git panel's and the sidebar's state. */
export class LayoutStore extends JsonStore<LayoutsState> {
  constructor(file: string | null) {
    super(file, LayoutsState, { last: null, saved: [] }, salvageLayouts);
  }
}

/** settings.json: the user's settings (hotkey overrides, worktree folder, mission defaults...). */
export class SettingsStore extends JsonStore<Settings> {
  /**
   * The settings as the daemon holds them: read from the file once, then changed only by a save
   * through the app. The Assistant's limits are settings (docs/SPEC.md, Assistant), and it has a
   * shell: a settings.json written behind the app's back must change nothing while the app runs.
   */
  #held: Settings | null = null;
  /** The first read, shared by every get() that comes while it runs (#478). */
  #reading: Promise<Settings> | null = null;

  constructor(file: string | null) {
    super(file, Settings, {}, salvageSettings);
  }

  /** A read that fails is not kept: the next one tries the file again. */
  override async get(): Promise<Settings> {
    if (this.#held) return this.#held;
    this.#reading ??= super
      .get()
      .then((read) => {
        // A save that finished while the file was read is newer than what was read.
        this.#held ??= read;
        return this.#held;
      })
      .finally(() => {
        this.#reading = null;
      });
    return this.#reading;
  }

  /** Held only once written: a save that fails leaves the settings as they were (#478). */
  override async put(value: Settings): Promise<void> {
    await super.put(value);
    this.#held = value;
  }
}

/** launches.json: the user's saved launches. */
export class LaunchStore extends JsonStore<LaunchesState> {
  constructor(file: string | null) {
    super(file, LaunchesState, { launches: [] }, salvageLaunches);
  }
}
