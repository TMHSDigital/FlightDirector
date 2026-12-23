import { WINDOW_KEYS, type WindowRequest } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  createWindowControl,
  DRIVING_SHOWN_MS,
  PAGE_ANSWER_MS,
  type Page,
  REQUEST_DEADLINE_MS,
  REQUEST_FRESH_MS,
  USER_PAUSE_MS,
} from './assistant-window.js';

type Spot = { x: number; y: number; name: string; protected: boolean };

/** A page with two controls: 1 is Launch (free), 2 is the Assistant's own Stop (protected). */
function fakePage(
  at: { blocked?: string; focus?: { name: string; protected: boolean; none: boolean } } = {},
) {
  const inputs: Record<string, unknown>[] = [];
  const asked: string[] = [];
  const spots: Record<number, Spot> = {
    1: { x: 40, y: 10, name: 'Launch', protected: false },
    2: { x: 40, y: 40, name: 'Stop', protected: true },
    // Named free, but something protected lies over it.
    3: { x: 240, y: 10, name: 'Under', protected: false },
  };
  const state = {
    blocked: at.blocked ?? null,
    focus: at.focus ?? { name: 'Filter', protected: false, none: false },
    visible: true,
    secret: null as string | null,
  };
  const page: Page = {
    capture: async () => ({ png: Buffer.from('png'), width: 800, height: 600, scale: 1 }),
    ask: async (expression) => {
      asked.push(expression);
      if (expression.includes('.blocked()')) return state.blocked;
      if (expression.includes('.privateShown()')) return state.secret;
      if (expression.includes('.outline()')) return [{ id: 1, role: 'button', name: 'Launch' }];
      if (expression.includes('.focused()')) return state.focus;
      if (expression.includes('.expect(')) return undefined;
      const target = /\.target\((\d+)\)/.exec(expression);
      if (target) return spots[Number(target[1])] ?? null;
      const point = /\.at\((\d+), (\d+)\)/.exec(expression);
      if (point) {
        const [x, y] = [Number(point[1]), Number(point[2])];
        const hit =
          y >= 30 && y < 50 ? spots[2] : x >= 190 ? { ...spots[3], protected: true } : spots[1];
        return { ...(hit as Spot), x, y };
      }
      throw new Error(`unexpected: ${expression}`);
    },
    visible: () => state.visible,
    input: (event) => void inputs.push(event),
  };
  return { page, inputs, asked, state };
}

function setup(at: Parameters<typeof fakePage>[0] = {}) {
  const board = fakePage(at);
  const clock = { now: 1000 };
  const timers: { fn: () => void; at: number }[] = [];
  const driving: boolean[] = [];
  const control = createWindowControl({
    pages: () => new Map([['board', board.page]]),
    update: () => ({ state: 'idle' }),
    onDriving: (on) => void driving.push(on),
    now: () => clock.now,
    later: (fn, ms) => timers.push({ fn, at: clock.now + ms }),
  });
  let id = 0;
  const run = (tool: WindowRequest['tool'], args: Record<string, unknown> = {}) =>
    control.handle({ type: 'window-request', id: ++id, tool, args });
  return { ...board, control, run, clock, timers, driving };
}

describe('window control in Electron main', () => {
  it('looks: a screenshot and the outline, and sends no input', async () => {
    const t = setup();
    const answer = await t.run('window_look');
    expect(answer).toMatchObject({ type: 'window-answer', id: 1, ok: true });
    expect(answer.image).toBe(Buffer.from('png').toString('base64'));
    expect(JSON.parse(answer.text)).toEqual({
      window: 'board',
      windows: ['board'],
      width: 800,
      height: 600,
      controls: [{ id: 1, role: 'button', name: 'Launch' }],
    });
    expect(t.inputs).toEqual([]);
    expect(t.driving).toEqual([]);
  });

  it('does not look while a page that is the user’s alone shows, nor hand one over', async () => {
    const t = setup();
    t.state.secret = 'Settings, Devices';
    const answer = await t.run('window_look');
    expect(answer.ok).toBe(false);
    expect(answer.image).toBeUndefined();
    expect(answer.text).toMatch(/Settings, Devices is on screen/);
    // One that opens while the picture is taken is not handed over either.
    t.state.secret = null;
    const capture = t.page.capture;
    t.page.capture = async (width) => {
      t.state.secret = 'Settings, Logs';
      return capture(width);
    };
    const late = await t.run('window_look');
    expect(late.ok).toBe(false);
    expect(late.image).toBeUndefined();
  });

  it('sends no input once the request is past its deadline (#583)', async () => {
    const t = setup();
    const ask = t.page.ask;
    // Each answer takes 4.5 seconds: four of them run past the request's 12.
    t.page.ask = async (expression) => {
      t.clock.now += 4500;
      return ask(expression);
    };
    const answer = await t.run('window_click', { id: 1 });
    expect(answer.ok).toBe(false);
    expect(answer.text).toMatch(/took too long/);
    expect(t.inputs).toEqual([]);
    expect(REQUEST_DEADLINE_MS).toBeLessThan(15_000);
  });

  it('clicks a control by its number, where the page says its middle is', async () => {
    const t = setup();
    const answer = await t.run('window_click', { id: 1 });
    expect(answer.ok).toBe(true);
    expect(t.inputs).toEqual([
      { type: 'mouseMove', x: 40, y: 10 },
      { type: 'mouseDown', x: 40, y: 10, button: 'left', clickCount: 1 },
      { type: 'mouseUp', x: 40, y: 10, button: 'left', clickCount: 1 },
    ]);
    // The page was told the click is main's own, before it was sent.
    expect(t.asked.at(-1)).toBe("window.__fdAssistant.expect('mousedown', 1)");
    expect(t.driving).toEqual([true]);
    // The banner goes a while after its last input.
    t.clock.now += DRIVING_SHOWN_MS;
    for (const timer of t.timers) timer.fn();
    expect(t.driving).toEqual([true, false]);
  });

  it('refuses a protected control: by number, by coordinates on it, and under something protected', async () => {
    const t = setup();
    for (const args of [{ id: 2 }, { x: 40, y: 40 }, { id: 3 }, { x: 240, y: 10 }]) {
      const answer = await t.run('window_click', args);
      expect([args, answer.ok]).toEqual([args, false]);
      expect(answer.text).toMatch(/not the Assistant's to use/);
    }
    expect((await t.run('window_scroll', { x: 40, y: 40, dy: 100 })).ok).toBe(false);
    expect(t.inputs).toEqual([]);
    expect(t.driving).toEqual([]);
  });

  it('double-clicks with each click checked: never a second one on what the first put there', async () => {
    const t = setup();
    expect((await t.run('window_click', { id: 1, double: true })).ok).toBe(true);
    expect(t.inputs.map((e) => [e.type, e.clickCount])).toEqual([
      ['mouseMove', undefined],
      ['mouseDown', 1],
      ['mouseUp', 1],
      ['mouseDown', 2],
      ['mouseUp', 2],
    ]);
    // The first click puts a protected control under the point.
    const moved = setup();
    const { ask, input } = moved.page;
    let clicked = false;
    moved.page.input = (event) => {
      if (event.type === 'mouseUp') clicked = true;
      input(event);
    };
    moved.page.ask = async (expression) => {
      const answer = await ask(expression);
      return clicked && expression.includes('.at(')
        ? { ...(answer as Spot), name: 'Stop', protected: true }
        : answer;
    };
    const answer = await moved.run('window_click', { id: 1, double: true });
    expect(answer.ok).toBe(false);
    expect(answer.text).toMatch(/Stop is not the Assistant's to use/);
    expect(moved.inputs.filter((e) => e.type === 'mouseDown')).toHaveLength(1);
  });

  it('refuses typing and keys while a protected control has the keyboard', async () => {
    // Tab can reach it; Enter or Space on it must not work.
    const t = setup({ focus: { name: 'Stop', protected: true, none: false } });
    for (const [tool, args] of [
      ['window_key', { key: 'Enter' }],
      ['window_key', { key: 'Space' }],
      ['window_type', { text: 'yes' }],
    ] as const) {
      expect([tool, (await t.run(tool, args)).ok]).toEqual([tool, false]);
    }
    expect(t.inputs).toEqual([]);
    const none = setup({ focus: { name: '', protected: false, none: true } });
    expect((await none.run('window_type', { text: 'hi' })).text).toMatch(/Click a field first/);
  });

  it('tells the page it drives before it types, so the user can stop it (#494)', async () => {
    const t = setup();
    expect((await t.run('window_type', { text: 'hi' })).ok).toBe(true);
    expect(t.asked.at(-1)).toBe("window.__fdAssistant.expect('char', 0)");
  });

  it('clears the wait for a page once it answers (#494)', async () => {
    const board = fakePage();
    const set: number[] = [];
    const cleared: unknown[] = [];
    const control = createWindowControl({
      pages: () => new Map([['board', board.page]]),
      update: () => ({ state: 'idle' }),
      onDriving: () => undefined,
      later: () => set.push(set.length + 1),
      cancel: (timer) => void cleared.push(timer),
    });
    await control.handle({ type: 'window-request', id: 1, tool: 'window_look', args: {} });
    expect(set.length).toBeGreaterThan(0);
    expect(cleared).toEqual(set);
  });

  it('types text only, and presses only the keys that cannot be a hotkey', async () => {
    const t = setup();
    expect((await t.run('window_type', { text: 'a\u0003b\r\n' })).ok).toBe(true);
    expect(t.inputs).toEqual([
      { type: 'char', keyCode: 'a' },
      { type: 'char', keyCode: 'b' },
    ]);
    t.inputs.length = 0;
    expect((await t.run('window_key', { key: 'Enter' })).ok).toBe(true);
    expect((await t.run('window_key', { key: 'Tab', shift: true })).ok).toBe(true);
    expect(t.inputs).toEqual([
      { type: 'keyDown', keyCode: 'Enter', modifiers: [] },
      { type: 'char', keyCode: '\r' },
      { type: 'keyUp', keyCode: 'Enter', modifiers: [] },
      { type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] },
      { type: 'keyUp', keyCode: 'Tab', modifiers: ['shift'] },
    ]);
    t.inputs.length = 0;
    // No key outside the list, no modifier but Shift with Tab: so no app hotkey can be sent.
    expect(Object.keys(WINDOW_KEYS).some((k) => /^F\d+$|Ctrl|Alt|Q$/.test(k))).toBe(false);
    for (const args of [
      { key: 'F1' },
      { key: 'Ctrl+Shift+Q' },
      { key: 'Q' },
      { key: 'Enter', shift: true },
      { key: 'Enter', ctrl: true, alt: true, modifiers: ['control', 'alt'] },
    ]) {
      await t.run('window_key', args);
    }
    // Whatever was asked, no key went out with Ctrl or Alt, and only a key from the list.
    const keys = t.inputs.filter((e) => e.type === 'keyDown' || e.type === 'keyUp');
    expect(keys.every((e) => (e.modifiers as string[]).length === 0)).toBe(true);
    expect(t.inputs.filter((e) => e.type === 'keyDown').map((e) => e.keyCode)).toEqual(['Enter']);
  });

  it('takes no input while the warning about Full is open', async () => {
    const t = setup({ blocked: 'the warning about Full is open, and only the user answers it' });
    for (const [tool, args] of [
      ['window_click', { id: 1 }],
      ['window_type', { text: 'x' }],
      ['window_key', { key: 'Escape' }],
      ['window_scroll', { x: 1, y: 1, dy: 10 }],
    ] as const) {
      const answer = await t.run(tool, args);
      expect([tool, answer.ok]).toEqual([tool, false]);
      expect(answer.text).toMatch(/only the user/);
    }
    expect(t.inputs).toEqual([]);
    // Looking is still fine.
    expect((await t.run('window_look')).ok).toBe(true);
  });

  it('stands down when the user uses the app, for a while', async () => {
    const t = setup();
    await t.run('window_click', { id: 1 });
    t.control.interrupted();
    expect(t.driving).toEqual([true, false]);
    const answer = await t.run('window_click', { id: 1 });
    expect(answer.ok).toBe(false);
    expect(answer.text).toMatch(/the user is using the app/);
    expect(t.inputs).toHaveLength(3);
    t.clock.now += USER_PAUSE_MS;
    expect((await t.run('window_click', { id: 1 })).ok).toBe(true);
  });

  it('drops an action the user interrupted part way through', async () => {
    const t = setup();
    const ask = t.page.ask;
    t.page.ask = async (expression) => {
      // The user clicks while main is still asking the page about the target.
      if (expression.includes('.target(')) t.control.interrupted();
      return ask(expression);
    };
    const answer = await t.run('window_click', { id: 1 });
    expect(answer.ok).toBe(false);
    expect(answer.text).toMatch(/took over/);
    expect(t.inputs).toEqual([]);
  });

  it('sends no input to a window the user cannot see, though it may still look', async () => {
    const t = setup();
    t.state.visible = false;
    for (const [tool, args] of [
      ['window_click', { id: 1 }],
      ['window_type', { text: 'x' }],
      ['window_key', { key: 'Enter' }],
      ['window_scroll', { x: 1, y: 1, dy: 10 }],
    ] as const) {
      const answer = await t.run(tool, args);
      expect([tool, answer.ok]).toEqual([tool, false]);
      expect(answer.text).toMatch(/hidden or minimized/);
    }
    expect((await t.run('window_look')).ok).toBe(true);
    expect(t.inputs).toEqual([]);
    expect(t.driving).toEqual([]);
  });

  it('gives up on a stalled page, and drops what waited too long behind it', async () => {
    const t = setup();
    const ask = t.page.ask;
    // A native dialog holds the page: it answers nothing until the user dismisses it.
    let stalled = true;
    const held: (() => void)[] = [];
    t.page.ask = (expression) =>
      stalled
        ? new Promise((resolve) => held.push(() => resolve(ask(expression))))
        : ask(expression);
    const tick = async () => {
      await new Promise((r) => setTimeout(r, 0));
      t.clock.now += PAGE_ANSWER_MS;
      for (const timer of t.timers.splice(0)) timer.fn();
    };
    const first = t.run('window_click', { id: 1 });
    const second = t.run('window_key', { key: 'Enter' });
    const third = t.run('window_type', { text: 'late' });
    // Main stops waiting for the page well before the daemon stops waiting for main.
    await tick();
    expect((await first).text).toMatch(/did not answer in time/);
    await tick();
    expect((await second).text).toMatch(/did not answer in time/);
    // By now the third has waited longer than the daemon will: it is not started at all.
    expect(2 * PAGE_ANSWER_MS).toBeGreaterThan(REQUEST_FRESH_MS);
    expect((await third).text).toMatch(/busy for too long/);
    // The user dismisses the dialog: nothing that was asked meanwhile is done now.
    stalled = false;
    for (const release of held) release();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.inputs).toEqual([]);
    expect(t.driving).toEqual([]);
  });

  it('says whether it is driving, for Quit to wait on', async () => {
    const t = setup();
    expect(t.control.driving()).toBe(false);
    await t.run('window_click', { id: 1 });
    expect(t.control.driving()).toBe(true);
    t.control.interrupted();
    expect(t.control.driving()).toBe(false);
  });

  it('answers wrong arguments, a missing window, and a control that is gone, without throwing', async () => {
    const t = setup();
    expect((await t.run('window_click', {})).text).toMatch(/Wrong arguments/);
    expect((await t.run('window_click', { x: 5 })).text).toMatch(/Wrong arguments/);
    expect((await t.run('window_click', { id: 1.5 })).text).toMatch(/Wrong arguments/);
    expect((await t.run('window_click', { id: '1); alert(1' })).text).toMatch(/Wrong arguments/);
    expect((await t.run('window_type', { text: '' })).text).toMatch(/Wrong arguments/);
    expect((await t.run('window_look', { window: 'desktop' })).text).toMatch(
      /no window named desktop/,
    );
    expect((await t.run('window_click', { id: 77 })).text).toMatch(/Look again/);
    t.page.capture = async () => {
      throw new Error('window destroyed');
    };
    expect((await t.run('window_look')).text).toMatch(/could not do that: window destroyed/);
    expect(JSON.parse((await t.run('app_update')).text)).toEqual({ state: 'idle' });
    expect(t.inputs).toEqual([]);
  });
});
