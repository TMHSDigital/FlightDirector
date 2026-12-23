// @vitest-environment jsdom
import { afterEach, beforeEach, expect as check, describe, it, vi } from 'vitest';
import {
  at,
  blocked,
  DRIVING_MS,
  driving,
  expect as expectInput,
  focused,
  isProtected,
  onInput,
  outline,
  privateShown,
  resetDrive,
  target,
} from './assistantDrive';

/** jsdom lays nothing out: give every element a box, by its data-box, and a hit test by point. */
function layout() {
  const boxOf = (el: Element) => {
    const [x = 0, y = 0, w = 0, h = 0] = (el.getAttribute('data-box') ?? '0,0,40,20')
      .split(',')
      .map(Number);
    return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return boxOf(this) as DOMRect;
  });
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = (x, y) =>
    [...document.querySelectorAll('[data-box]')].reverse().find((el) => {
      const b = boxOf(el);
      return x >= b.left && x < b.right && y >= b.top && y < b.bottom;
    }) ?? null;
}

beforeEach(() => {
  layout();
  resetDrive();
  document.body.innerHTML = `
    <button data-box="0,0,80,20">Launch</button>
    <section data-assistant-protected>
      <button data-box="0,30,80,20" id="stop">Stop</button>
    </section>
    <input data-box="0,60,80,20" aria-label="Filter flights" />
    <button data-box="0,90,80,20" disabled>Clear</button>
    <button data-box="0,120,0,0">Collapsed</button>
    <div hidden><button data-box="0,150,80,20">Hidden</button></div>
    <button data-box="0,5000,80,20">Far below</button>
    <button data-box="200,0,80,20" id="under">Under</button>
    <div data-assistant-protected data-box="190,0,100,30" id="cover">cover</div>`;
});
afterEach(() => vi.restoreAllMocks());

describe('the page side of window control', () => {
  it('lists the controls on screen with a role, a name, and a number', () => {
    const items = outline();
    check(items.map((i) => [i.id, i.role, i.name])).toEqual([
      [1, 'button', 'Launch'],
      [2, 'button', 'Stop'],
      [3, 'text', 'Filter flights'],
      [4, 'button', 'Clear'],
      [5, 'button', 'Under'],
    ]);
    check(items[1]).toMatchObject({ protected: true, x: 0, y: 30, w: 80, h: 20 });
    check(items[0]?.protected).toBeUndefined();
    check(items[3]?.disabled).toBe(true);
  });

  it('gives the middle of a numbered control, and nothing once it is gone', () => {
    outline();
    check(target(1)).toEqual({ x: 40, y: 10, name: 'Launch', protected: false });
    check(target(2)?.protected).toBe(true);
    check(target(99)).toBeNull();
    document.querySelector('button')?.remove();
    check(target(1)).toBeNull();
    // A new look numbers afresh.
    check(outline()[0]?.name).toBe('Stop');
  });

  it('judges a click by what it would land on, not only by what was named', () => {
    outline();
    // "Under" is not protected itself, but a protected element lies over its middle.
    check(isProtected(document.getElementById('under'))).toBe(false);
    check(target(5)?.protected).toBe(true);
    check(at(240, 10).protected).toBe(true);
    check(at(40, 40)).toMatchObject({ protected: true, name: 'Stop' });
    check(at(40, 10).protected).toBe(false);
    check(at(900, 900)).toEqual({ x: 900, y: 900, name: '', protected: false });
  });

  it('says what has the keyboard, and whether it is protected', () => {
    check(focused()).toEqual({ name: '', protected: false, none: true });
    (document.querySelector('input') as HTMLElement).focus();
    check(focused()).toEqual({ name: 'Filter flights', protected: false, none: false });
    (document.getElementById('stop') as HTMLElement).focus();
    check(focused()).toMatchObject({ protected: true, none: false });
    // Any flight's terminal: what the Assistant types into a flight goes through its prompt tools.
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="xterm"><textarea id="term" aria-label="Terminal input"></textarea></div>',
    );
    (document.getElementById('term') as HTMLElement).focus();
    check(focused()).toMatchObject({ protected: true, none: false });
  });

  it('says when a page the Assistant may not see is on screen', () => {
    check(privateShown()).toBeNull();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<section hidden><div id="phone" data-assistant-private="Settings, Devices">x</div></section>',
    );
    // A page behind another (hidden) does not count.
    check(privateShown()).toBeNull();
    document.querySelector('section[hidden]')?.removeAttribute('hidden');
    const phone = document.getElementById('phone') as HTMLElement;
    phone.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50 }) as DOMRect;
    check(privateShown()).toBe('Settings, Devices');
  });

  it('takes no input at all while the warning about Full is open', () => {
    check(blocked()).toBeNull();
    document.body.insertAdjacentHTML('beforeend', '<div class="assistant-full-confirm"></div>');
    check(blocked()).toMatch(/only the user/);
  });

  it("tells the user's input from what main announced, only while it drives", () => {
    const interrupted = vi.fn();
    // Nothing is driving: the user's own clicks are just clicks.
    onInput('mousedown', interrupted, 1000);
    check(interrupted).not.toHaveBeenCalled();
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    expectInput('mousedown');
    expectInput('keydown', 2);
    onInput('mousedown', interrupted, 1001);
    onInput('keydown', interrupted, 1002);
    onInput('keydown', interrupted, 1003);
    check(interrupted).not.toHaveBeenCalled();
    // One more than announced is the user's.
    onInput('keydown', interrupted, 1004);
    check(interrupted).toHaveBeenCalledTimes(1);
    // Told once: the next event is not news again until main drives again.
    onInput('wheel', interrupted, 1005);
    check(interrupted).toHaveBeenCalledTimes(1);
    expectInput('mousedown');
    onInput('mousedown', interrupted, 1000 + DRIVING_MS + 1);
    onInput('wheel', interrupted, 1000 + DRIVING_MS + 1);
    check(interrupted).toHaveBeenCalledTimes(1);
  });

  it("says it drives from main's announcement until the user's own press, or the time is up", () => {
    check(driving(1000)).toBe(false);
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    expectInput('mousedown');
    // Main's right-click: its press was announced, so the context menu after it is main's too.
    onInput('mousedown', () => {}, 1001);
    check(driving(1002)).toBe(true);
    check(driving(1000 + DRIVING_MS)).toBe(false);
    // The user's own press ends it at once: their own right-click is theirs.
    onInput('mousedown', () => {}, 1003);
    check(driving(1004)).toBe(false);
  });

  it('stops the Assistant for input in any window while it drives another (#564)', async () => {
    // Two windows: the board, which main drives, and a pop-out, each with its own copy.
    vi.resetModules();
    const board = await import('./assistantDrive');
    vi.resetModules();
    const popout = await import('./assistantDrive');
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    board.expect('mousedown', 1);
    // Main tells every window it is driving.
    board.mainDriving(true, 5000);
    popout.mainDriving(true, 5000);
    const boardStop = vi.fn();
    const popoutStop = vi.fn();
    board.onInput('mousedown', boardStop, 5001); // main's own click
    check(boardStop).not.toHaveBeenCalled();
    popout.onInput('keydown', popoutStop, 5100); // the user, in the pop-out
    check(popoutStop).toHaveBeenCalledTimes(1);
    // Once main has stopped driving, input anywhere is just input.
    popout.mainDriving(false, 9000);
    popout.onInput('keydown', popoutStop, 9001);
    check(popoutStop).toHaveBeenCalledTimes(1);
  });

  it('counts the user in while main types, which announces no event of its own (#494)', () => {
    const interrupted = vi.fn();
    vi.spyOn(Date, 'now').mockReturnValue(50_000);
    expectInput('char', 0);
    onInput('mousedown', interrupted, 50_001);
    check(interrupted).toHaveBeenCalledTimes(1);
  });
});
