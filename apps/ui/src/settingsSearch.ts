// Settings' pages and the search over every setting on them (#526). Pure, so it can be tested.

/** Settings' pages, in the order of their groups below. */
export const SETTINGS_SECTIONS = [
  { id: 'notifications', label: 'Notifications' },
  { id: 'font', label: 'Font size' },
  { id: 'hotkeys', label: 'Hotkeys' },
  { id: 'claude', label: 'Claude Code' },
  { id: 'prompts', label: 'Prompts' },
  // What every flight is refused is the user's alone to say (#519).
  { id: 'rules', label: 'Rules', protect: true },
  { id: 'worktrees', label: 'Worktrees' },
  { id: 'repos', label: 'Repos' },
  { id: 'missions', label: 'Missions' },
  { id: 'assistant', label: 'Assistant' },
  { id: 'actions', label: 'Quick actions' },
  { id: 'log', label: 'Assistant log' },
  // Device access and the logs are the user's alone: window control neither opens nor sees them.
  { id: 'phone', label: 'Devices', protect: true },
  { id: 'apps', label: 'Connected apps', protect: true },
  { id: 'updates', label: 'Updates' },
  { id: 'logs', label: 'Logs', protect: true },
  { id: 'about', label: 'About' },
] as const;

export type SettingsPage = (typeof SETTINGS_SECTIONS)[number]['id'];

/** The groups down Settings' left (#769), each with what is in it and its pages, shown as tabs. */
export const SETTINGS_GROUPS: readonly {
  label: string;
  about: string;
  pages: readonly [SettingsPage, ...SettingsPage[]];
}[] = [
  {
    label: 'You',
    about: 'Notifications, font size, hotkeys',
    pages: ['notifications', 'font', 'hotkeys'],
  },
  {
    label: 'Flights',
    about: 'Claude Code, prompts, rules, worktrees, repos, missions',
    pages: ['claude', 'prompts', 'rules', 'worktrees', 'repos', 'missions'],
  },
  {
    label: 'Assistant',
    about: 'What it may do, quick actions, its log',
    pages: ['assistant', 'actions', 'log'],
  },
  {
    label: 'Devices and apps',
    about: 'Your phone, other programs',
    pages: ['phone', 'apps'],
  },
  {
    label: 'FlightDirector',
    about: 'Updates, logs, about',
    pages: ['updates', 'logs', 'about'],
  },
];

/** The group a page is in. */
export const settingsGroup = (page: SettingsPage) =>
  SETTINGS_GROUPS.find((g) => g.pages.includes(page)) as (typeof SETTINGS_GROUPS)[number];

/** A page as its tab shows it, and whether it is the user's alone to open. */
export function settingsSection(page: SettingsPage): {
  id: SettingsPage;
  label: string;
  protect?: boolean;
} {
  return SETTINGS_SECTIONS.find((s) => s.id === page) as (typeof SETTINGS_SECTIONS)[number];
}

/**
 * The page Settings opens on: the one asked for, or the one last used ('last'), as the board keeps
 * it. Never a page that is the user's alone while the Assistant uses the window.
 */
export function settingsStart(
  asked: SettingsPage | 'last',
  last: string | undefined,
  assistant: boolean,
): SettingsPage {
  const id = asked === 'last' ? last : asked;
  const section = SETTINGS_SECTIONS.find((s) => s.id === id);
  if (!section || (assistant && 'protect' in section)) return 'notifications';
  return section.id;
}

/**
 * One setting the search finds: its page, the label it has there (what is highlighted), and other
 * words someone may look for it by.
 */
export interface SettingEntry {
  page: SettingsPage;
  label: string;
  words?: string;
}

/** Every labelled setting on every page. A test keeps it in step with the pages. */
export const SETTINGS_INDEX: readonly SettingEntry[] = [
  {
    page: 'notifications',
    label: 'Toast when a flight finishes while FlightDirector is not in front',
    words: 'notification done finished alert',
  },
  {
    page: 'notifications',
    label: "Toast when a flight's pull request checks fail",
    words: 'notification pr github ci alert',
  },
  {
    page: 'notifications',
    label: 'Open a window when a flight or the Assistant asks you something',
    words: 'popup pop-up dialog question ask asks modal blur',
  },
  { page: 'font', label: 'Font size', words: 'text terminal zoom bigger smaller larger' },
  {
    page: 'font',
    label: 'Draw terminals with the graphics card',
    words: 'gpu webgl cpu slow text letters spacing blurry renderer',
  },
  { page: 'hotkeys', label: 'Hotkeys', words: 'keys shortcuts keyboard bindings' },
  { page: 'worktrees', label: 'Worktrees', words: 'worktree folder root remove clean disk' },
  { page: 'prompts', label: 'Prompts', words: 'reusable saved follow-up chips' },
  { page: 'missions', label: 'Members at most', words: 'mission cap crew' },
  { page: 'missions', label: 'Permission mode', words: 'mission mode' },
  { page: 'missions', label: 'Model', words: 'mission' },
  { page: 'missions', label: 'Instructions for every Director', words: 'standing rules' },
  { page: 'missions', label: 'Goal templates', words: 'template goal mission' },
  {
    page: 'repos',
    label: 'Repos',
    words:
      'repo defaults base branch test command worktree folder instructions copy files env setup step install mcp servers memory',
  },
  {
    page: 'rules',
    label: 'Rules',
    words: 'rule deny refuse never always ask block permission guard command git push env',
  },
  { page: 'assistant', label: 'Run the Assistant', words: 'on off enable start' },
  { page: 'assistant', label: 'Its session', words: 'assistant' },
  { page: 'assistant', label: 'Its permission mode', words: 'assistant mode' },
  { page: 'assistant', label: 'Its model', words: 'assistant' },
  { page: 'assistant', label: 'Let it use Claude in Chrome', words: 'chrome browser' },
  {
    page: 'assistant',
    label: 'Your notes for the Assistant',
    words: 'instructions standing nickname remember always',
  },
  {
    page: 'assistant',
    label: 'Talk to the Assistant',
    words: 'voice speak dictation microphone speech',
  },
  { page: 'assistant', label: 'Your notes', words: 'assistant instructions' },
  { page: 'assistant', label: 'Dictation', words: 'assistant voice' },
  { page: 'assistant', label: 'Remote Control', words: 'duet claude.ai claude app away' },
  { page: 'assistant', label: 'Reachable from Claude Duet', words: 'remote control' },
  { page: 'assistant', label: 'Session name', words: 'remote control duet' },
  { page: 'assistant', label: 'Also every flight', words: 'remote control duet' },
  { page: 'assistant', label: 'Hands off', words: 'folders exclude ignore' },
  { page: 'assistant', label: 'What it may do', words: 'level limited full' },
  { page: 'assistant', label: 'Limited: it asks me first', words: 'level' },
  { page: 'assistant', label: 'Full: let the Assistant act as me', words: 'level' },
  {
    page: 'assistant',
    label: "In Full, let it answer cards from a flight's agents",
    words: 'permission background agent subagent hook confirm',
  },
  { page: 'log', label: 'Assistant log', words: 'the assistant log history what it did' },
  { page: 'log', label: 'Show', words: 'assistant log filter' },
  { page: 'actions', label: 'Quick actions', words: 'assistant buttons repeat' },
  {
    page: 'phone',
    label: 'Devices',
    words: 'phone device tailscale pair mobile laptop second pc computer',
  },
  {
    page: 'apps',
    label: 'Connected apps',
    words:
      'connect app pair program link digits assistant remove voice speak answer cards message flights',
  },
  { page: 'claude', label: 'Sign in to Claude Code', words: 'login account auth sign-in' },
  {
    page: 'claude',
    label: "Show the plan's usage",
    words: 'usage limit rate 5-hour weekly status line meter',
  },
  {
    page: 'claude',
    label: 'Run what flights start at low priority',
    words: 'cpu slow pc performance tests builds background priority',
  },
  {
    page: 'claude',
    label: 'Put idle flights to sleep',
    words: 'asleep memory ram wake resume long idle hours never',
  },
  {
    page: 'claude',
    label: 'Also flights with Remote Control',
    words: 'sleep asleep idle memory claude.ai duet',
  },
  {
    page: 'claude',
    label: 'Keep a permission prompt waiting',
    words: 'countdown timeout two minutes blocked time limit card auto mode removal',
  },
  { page: 'updates', label: 'Updates', words: 'update version check release' },
  { page: 'logs', label: 'Detailed logging', words: 'trace debug' },
  { page: 'logs', label: 'Level', words: 'detailed logging trace debug' },
  { page: 'logs', label: 'Include content', words: 'trace typed text output' },
  { page: 'logs', label: 'Delete traces', words: 'trace' },
  { page: 'logs', label: 'Activity record', words: 'history commands edits' },
  {
    page: 'logs',
    label: 'Keep a record of what each flight ran and edited',
    words: 'activity record',
  },
  { page: 'logs', label: 'Record a bug', words: 'trace bug report' },
  { page: 'logs', label: 'Daemon errors', words: 'errors warnings' },
  { page: 'logs', label: 'Read the logs', words: 'trace daemon.log' },
  { page: 'logs', label: 'Open logs folder', words: 'logs' },
  { page: 'logs', label: 'Copy diagnostics', words: 'bug report' },
  { page: 'logs', label: 'Send feedback', words: 'bug idea issue' },
  { page: 'about', label: 'License', words: 'licence polyform' },
  { page: 'about', label: 'Third-party notices', words: 'licence license' },
  { page: 'about', label: 'Changelog', words: 'release notes' },
  { page: 'about', label: 'Help and security', words: 'support report vulnerability' },
  { page: 'about', label: 'Support the project', words: 'donate sponsor coffee' },
];

/** A page with its group before it, unless both have one name: "Flights, Rules". */
export function pageInGroup(page: SettingsPage): string {
  const group = settingsGroup(page).label;
  const { label } = settingsSection(page);
  return group === label ? label : `${group}, ${label}`;
}

/** One page's settings that match a search, in Settings' order. */
export interface SettingsHits {
  page: SettingsPage;
  /** The page with its group before it: "Flights, Rules". */
  label: string;
  protect: boolean;
  settings: string[];
}

/**
 * The settings that match `query`, by page: every word typed is found, in any case, in a setting's
 * label, its other words, or its page's or group's name. An empty query finds nothing.
 */
export function searchSettings(query: string): SettingsHits[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const hits: SettingsHits[] = [];
  for (const section of SETTINGS_SECTIONS) {
    const settings = SETTINGS_INDEX.filter((e) => {
      if (e.page !== section.id) return false;
      const text = `${e.label} ${e.words ?? ''} ${pageInGroup(section.id)}`.toLowerCase();
      return words.every((w) => text.includes(w));
    }).map((e) => e.label);
    if (settings.length > 0) {
      hits.push({
        page: section.id,
        label: pageInGroup(section.id),
        protect: 'protect' in section && section.protect,
        settings,
      });
    }
  }
  return hits;
}

/** A control's label as the search compares it: its words, with runs of space as one. */
export const labelText = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();
