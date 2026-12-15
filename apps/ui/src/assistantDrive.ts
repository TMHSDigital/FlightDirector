// The page's part of window control (docs/SPEC.md, Assistant). Electron main looks at and uses
// this window for the Assistant; it asks the page, through `window.__fdAssistant`, what controls
// are on screen, what is at a point, what has focus, and whether each is protected. The page only
// answers: main decides, and main sends the input. Protected controls carry
// `data-assistant-protected` (the Assistant's own row, tile, cards, and settings, the hotkeys,
// and its warning), and nothing inside one is the Assistant's to click or type into.

/** One control on screen, as the Assistant is told of it. */
export interface OutlineItem {
  /** Good until the next look. */
  id: number;
  role: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Not the Assistant's to use. */
  protected?: true;
  disabled?: true;
}

export const PROTECTED = 'data-assistant-protected';
/** While this shows, every input of the Assistant's is refused: the warning before Full. */
const WARNING = '.assistant-full-confirm';
const CONTROLS =
  'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [data-row], .xterm';
const MAX_ITEMS = 400;
const MAX_NAME = 80;

let numbered = new Map<number, WeakRef<Element>>();
/** Input events Electron main said it is about to send, by type. */
const expected = new Map<string, number>();
/** Until when an event main did not announce counts as the user taking over. */
let drivingUntil = 0;
/** How long after main's last input the user's own input still interrupts it. */
export const DRIVING_MS = 8000;

const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

function nameOf(el: Element): string {
  const input = el as HTMLInputElement;
  const label =
    el.getAttribute('aria-label') ||
    input.labels?.[0]?.textContent ||
    el.closest('label')?.textContent ||
    (el.matches('.xterm') ? 'terminal' : null) ||
    clean(el.textContent) ||
    el.getAttribute('title') ||
    input.placeholder ||
    '';
  return clean(label).slice(0, MAX_NAME);
}

function roleOf(el: Element): string {
  const role = el.getAttribute('role');
  if (role) return role;
  if (el.matches('.xterm')) return 'terminal';
  if (el.hasAttribute('data-row')) return 'row';
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'input') return (el as HTMLInputElement).type || 'textbox';
  if (tag === 'select') return 'listbox';
  if (tag === 'textarea') return 'textbox';
  return tag === 'summary' ? 'button' : tag;
}

/** Whether an element is one the Assistant may not use. */
export function isProtected(el: Element | null): boolean {
  return el?.closest(`[${PROTECTED}]`) != null;
}

/** Why no input of the Assistant's is taken at all right now, or null. */
export function blocked(): string | null {
  return document.querySelector(WARNING)
    ? 'the warning about Full is open, and only the user answers it'
    : null;
}

function describe(el: Element, id: number): OutlineItem | null {
  const box = el.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return null;
  if (box.bottom < 0 || box.right < 0 || box.top > innerHeight || box.left > innerWidth)
    return null;
  if (el.closest('[hidden], [aria-hidden="true"]')) return null;
  return {
    id,
    role: roleOf(el),
    name: nameOf(el),
    x: Math.round(box.left),
    y: Math.round(box.top),
    w: Math.round(box.width),
    h: Math.round(box.height),
    ...(isProtected(el) ? { protected: true as const } : {}),
    ...((el as HTMLButtonElement).disabled ? { disabled: true as const } : {}),
  };
}

/** The controls on screen, top to bottom. Their numbers replace those of the look before. */
export function outline(): OutlineItem[] {
  numbered = new Map();
  const items: OutlineItem[] = [];
  let id = 0;
  for (const el of document.querySelectorAll(CONTROLS)) {
    const item = describe(el, id + 1);
    if (!item) continue;
    id++;
    numbered.set(id, new WeakRef(el));
    items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

export interface Spot {
  x: number;
  y: number;
  name: string;
  protected: boolean;
}

/** The middle of the control with this number, brought into view; null when it is gone. */
export function target(id: number): Spot | null {
  const el = numbered.get(id)?.deref();
  if (!el?.isConnected) return null;
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const box = el.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return null;
  const x = Math.round(box.left + box.width / 2);
  const y = Math.round(box.top + box.height / 2);
  // What a click there would really land on decides, not only the control that was named.
  return { x, y, name: nameOf(el), protected: isProtected(el) || at(x, y).protected };
}

/** What is at a point of the window. */
export function at(x: number, y: number): Spot {
  const el = document.elementFromPoint(x, y);
  return { x, y, name: el ? nameOf(el) : '', protected: el === null ? false : isProtected(el) };
}

/**
 * What has the keyboard: typing and keys go there. `none` when nothing a key would act on has. A
 * flight's terminal never takes the Assistant's keys: what it types into a flight goes through
 * its prompt tools and their checks (a `!` line in a terminal runs with no permission prompt, and
 * a flight that needs the user is theirs to answer). Clicking a tile to look at it still works.
 */
export function focused(): { name: string; protected: boolean; none: boolean } {
  const el = document.activeElement;
  const none = el === null || el === document.body || el === document.documentElement;
  const terminal = el?.closest('.xterm') != null;
  return { name: el && !none ? nameOf(el) : '', protected: terminal || isProtected(el), none };
}

/** Electron main is about to send this many events of this type; they are not the user's. */
export function expect(type: string, count = 1): void {
  expected.set(type, (expected.get(type) ?? 0) + count);
  drivingUntil = Date.now() + DRIVING_MS;
}

/** An input event arrived: one main announced is its own; any other, while it drives, is the user's. */
export function onInput(type: string, interrupted: () => void, now = Date.now()): void {
  // What main announced and never arrived is forgotten once it stops driving, so it cannot
  // swallow the user's own input later.
  if (now >= drivingUntil) expected.clear();
  const left = expected.get(type) ?? 0;
  if (left > 0) {
    expected.set(type, left - 1);
    return;
  }
  if (now < drivingUntil) {
    drivingUntil = 0;
    expected.clear();
    interrupted();
  }
}

/**
 * Electron main says it is driving one of the app's windows (`on`), or has stopped. Every window
 * hears it, so the user's input in any of them, not only the one being driven, is theirs and
 * makes the Assistant stand down (#564). What main announced here is still its own.
 */
export function mainDriving(on: boolean, now = Date.now()): void {
  drivingUntil = on ? Math.max(drivingUntil, now + DRIVING_MS) : 0;
}

/**
 * Whether Electron main is driving this window now: it announced input here a moment ago and the
 * user has not pressed anything of their own since (which ends it at once, in onInput). Set before
 * main's input arrives, unlike the banner, which comes over IPC.
 */
export function driving(now = Date.now()): boolean {
  return now < drivingUntil;
}

/** For tests: forget what was numbered and expected. */
export function resetDrive(): void {
  numbered = new Map();
  expected.clear();
  drivingUntil = 0;
}

/** Marks what the Assistant may not even look at (phone pairing, the trace): no window_look then. */
export const PRIVATE = 'data-assistant-private';

/** What is on screen that the Assistant may not see, by name, or null. */
export function privateShown(): string | null {
  for (const el of document.querySelectorAll(`[${PRIVATE}]`)) {
    if (el.closest('[hidden], [aria-hidden="true"]')) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) continue;
    if (box.bottom < 0 || box.right < 0 || box.top > innerHeight || box.left > innerWidth) continue;
    return el.getAttribute(PRIVATE) || 'a page that is the user’s alone';
  }
  return null;
}

const api = { outline, target, at, focused, blocked, expect, privateShown };
export type AssistantDrive = typeof api;

/**
 * Put the page's answers where Electron main asks for them, and tell main when the user takes
 * over. Called once in each window (the board and every pop-out).
 */
export function installAssistantDrive(interrupted: () => void): void {
  (window as unknown as { __fdAssistant: AssistantDrive }).__fdAssistant = api;
  for (const type of ['mousedown', 'keydown', 'wheel']) {
    window.addEventListener(type, () => onInput(type, interrupted), {
      capture: true,
      passive: true,
    });
  }
}
