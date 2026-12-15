// Window control for the Assistant (docs/SPEC.md, Assistant), in Electron main: the daemon asks
// over its own stdio (daemon-process.ts), and this looks at one of the app's own windows or sends
// it mouse and keyboard input, in-process. The page says what is on screen, what is at a point,
// what has focus, and whether each is protected (apps/ui/src/assistantDrive.ts); the decisions
// are made here. Whether the Assistant may send input at all (Full only) is the daemon's to
// decide before it asks. Kept free of electron so it can be unit tested: main.ts passes the pages.
import {
  errorText,
  WINDOW_FOCUS,
  WINDOW_INPUTS,
  WINDOW_KEY_CHARS,
  WINDOW_KEYS,
  WINDOW_SPOT,
  type WindowAnswer,
  type WindowRequest,
} from '@fd/shared';

/** One of the app's windows, as far as this needs it. */
export interface Page {
  /** A PNG of the page at its own size in CSS pixels, so a point in it is a point in the page. */
  capture(maxWidth: number): Promise<{ png: Buffer; width: number; height: number; scale: number }>;
  /** Evaluate an expression in the page and give back its (JSON) value. */
  ask(expression: string): Promise<unknown>;
  /** Whether the user can see this window now: shown, and not minimized. */
  visible(): boolean;
  /** Deliver one input event (Electron's sendInputEvent). */
  input(event: Record<string, unknown>): void;
}

/** The widest screenshot sent; a wider window is scaled down to it. */
export const MAX_SHOT_WIDTH = 1600;
/** How long the Assistant's window input is refused after the user's own. */
export const USER_PAUSE_MS = 5000;
/**
 * How long a request may wait for its turn, and how long the page gets to answer one question.
 * Both are well inside the daemon's own wait (15 seconds), so nothing is done for a request the
 * daemon has already given up on.
 */
export const REQUEST_FRESH_MS = 8000;
export const PAGE_ANSWER_MS = 5000;
/**
 * The whole of a request, from when main got it to its last input: past this no input is sent,
 * since the daemon (which waits 15 seconds) may have told the Assistant it failed, and its retry
 * would do the action twice (#583).
 */
export const REQUEST_DEADLINE_MS = 12_000;
/** How long after its last input the banner stays. */
export const DRIVING_SHOWN_MS = 4000;
export interface WindowControlDeps {
  /** The app's own windows by name: `board`, and each pop-out. */
  pages: () => Map<string, Page>;
  /** The update state, for app_update. */
  update: () => unknown;
  /** The banner "Assistant is using the app": shown while it drives. */
  onDriving: (on: boolean) => void;
  now?: () => number;
  later?: (fn: () => void, ms: number) => unknown;
  /** Clears what `later` returned. */
  cancel?: (timer: unknown) => void;
}

export interface WindowControl {
  /** Answer one request from the daemon. Never throws. */
  handle(request: WindowRequest): Promise<WindowAnswer>;
  /** The user used the mouse or keyboard, or pressed Stop: the Assistant's input stands down. */
  interrupted(): void;
  /** Whether it is using a window right now (the banner shows). */
  driving(): boolean;
}

class Refused extends Error {}
class WrongArguments extends Error {}

/** A request's arguments, checked; a WrongArguments says which one is wrong. */
function checked<T>(
  schema: {
    safeParse(
      v: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  args: unknown,
): T {
  const parsed = schema.safeParse(args);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new WrongArguments(
    `${issue?.path.join('.') || 'the arguments'}: ${issue?.message ?? 'invalid'}`,
  );
}

export function createWindowControl(deps: WindowControlDeps): WindowControl {
  const now = deps.now ?? Date.now;
  const later = deps.later ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  // A timer of one's own is cleared once it is not needed; an injected one (tests) is left be.
  const cancel: (timer: unknown) => void = deps.later
    ? (deps.cancel ?? (() => undefined))
    : (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>);
  let pausedUntil = 0;
  /** Bumped when the user takes over, so an action part way through stops. */
  let turn = 0;
  let drivingSeq = 0;
  let drivingNow = false;
  /** One request at a time: a click is several steps, and two must not interleave. */
  let queue: Promise<unknown> = Promise.resolve();

  const driving = () => {
    const mine = ++drivingSeq;
    drivingNow = true;
    deps.onDriving(true);
    later(() => {
      if (mine !== drivingSeq) return;
      drivingNow = false;
      deps.onDriving(false);
    }, DRIVING_SHOWN_MS);
  };

  /** A page that answers in time or not at all: a stalled one (a native dialog) holds nothing up. */
  const inTime = <T>(work: Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = later(
        () => reject(new Refused('the window did not answer in time')),
        PAGE_ANSWER_MS,
      );
      // Its timer goes once the page answers (#494), not 5 seconds after every look and ask.
      work.then(resolve, reject).finally(() => cancel(timer));
    });
  const pageOf = (name: string | undefined): Page => {
    const pages = deps.pages();
    const raw = pages.get(name ?? 'board');
    const page: Page | undefined = raw && {
      capture: (maxWidth) => inTime(raw.capture(maxWidth)),
      ask: (expression) => inTime(raw.ask(expression)),
      visible: () => raw.visible(),
      input: (event) => raw.input(event),
    };
    if (!page) {
      throw new Refused(
        `there is no window named ${name ?? 'board'}. The windows are: ${[...pages.keys()].join(', ') || 'none'}`,
      );
    }
    return page;
  };

  /** What every input checks first; throws a Refused. */
  const mayAct = async (page: Page): Promise<number> => {
    if (now() < pausedUntil) {
      throw new Refused('the user is using the app themselves right now. Wait, then look again');
    }
    // Never in a window the user cannot see: what it does there would be done unseen.
    if (!page.visible()) {
      throw new Refused(
        'that window is hidden or minimized, and the user could not see what was done',
      );
    }
    const why = await page.ask('window.__fdAssistant.blocked()');
    if (typeof why === 'string') throw new Refused(why);
    return turn;
  };
  /** When the request being handled must be done by (requests are handled one at a time). */
  let deadline = Number.POSITIVE_INFINITY;
  const stillMine = (started: number) => {
    if (started !== turn) throw new Refused('the user took over before it was done');
    if (now() > deadline) {
      throw new Refused('the window took too long to answer. Look again, then try once more');
    }
  };

  async function act(request: WindowRequest): Promise<Omit<WindowAnswer, 'type' | 'id'>> {
    switch (request.tool) {
      case 'app_update':
        return { ok: true, text: JSON.stringify(deps.update() ?? null) };
      case 'window_look': {
        const args = checked(WINDOW_INPUTS.window_look, request.args);
        const page = pageOf(args.window);
        // Phone pairing or the trace on screen: not the Assistant's to see, in either level.
        const unseen = async () => {
          const secret = await page.ask('window.__fdAssistant.privateShown()');
          if (typeof secret === 'string') {
            throw new Refused(
              `${secret} is on screen, which is the user's alone to see. Look again once it is closed`,
            );
          }
        };
        await unseen();
        const [shot, controls] = await Promise.all([
          page.capture(MAX_SHOT_WIDTH),
          page.ask('window.__fdAssistant.outline()'),
        ]);
        // Asked again once taken: what opened meanwhile is not handed over either.
        await unseen();
        return {
          ok: true,
          image: shot.png.toString('base64'),
          text: JSON.stringify({
            window: args.window ?? 'board',
            windows: [...deps.pages().keys()],
            width: shot.width,
            height: shot.height,
            // Past the widest screenshot the picture is smaller than the window: a point read
            // off the picture is multiplied by this to get a point in the window.
            ...(shot.scale !== 1 ? { pictureScale: shot.scale } : {}),
            controls,
          }),
        };
      }
      case 'window_click': {
        const args = checked(WINDOW_INPUTS.window_click, request.args);
        const page = pageOf(args.window);
        const mine = await mayAct(page);
        const asked =
          args.id !== undefined
            ? await page.ask(`window.__fdAssistant.target(${args.id})`)
            : await page.ask(`window.__fdAssistant.at(${args.x}, ${args.y})`);
        if (asked === null) {
          throw new Refused(`control ${args.id} is no longer there. Look again with window_look`);
        }
        const spot = WINDOW_SPOT.parse(asked);
        // By number or by coordinates, the element the click would land on decides.
        const landing = WINDOW_SPOT.parse(
          await page.ask(`window.__fdAssistant.at(${spot.x}, ${spot.y})`),
        );
        if (spot.protected || landing.protected) {
          throw new Refused(
            `${spot.name || landing.name || 'that control'} is not the Assistant's to use: it belongs to the user alone`,
          );
        }
        stillMine(mine);
        const clickCount = args.double ? 2 : 1;
        const base = { x: spot.x, y: spot.y, button: args.button ?? 'left', clickCount };
        for (let i = 1; i <= clickCount; i++) {
          if (i > 1) {
            // The first click can change what is under the point: the second is checked again.
            const now = WINDOW_SPOT.parse(
              await page.ask(`window.__fdAssistant.at(${spot.x}, ${spot.y})`),
            );
            if (now.protected) {
              throw new Refused(
                `${now.name || 'what the first click put there'} is not the Assistant's to use: it clicked once, and not again`,
              );
            }
            stillMine(mine);
          }
          await page.ask(`window.__fdAssistant.expect('mousedown', 1)`);
          stillMine(mine);
          driving();
          if (i === 1) page.input({ type: 'mouseMove', x: spot.x, y: spot.y });
          page.input({ type: 'mouseDown', ...base, clickCount: i });
          page.input({ type: 'mouseUp', ...base, clickCount: i });
        }
        return {
          ok: true,
          text: `Clicked ${spot.name || `(${spot.x}, ${spot.y})`}. Look again to see what changed.`,
        };
      }
      case 'window_type': {
        const args = checked(WINDOW_INPUTS.window_type, request.args);
        const page = pageOf(args.window);
        const mine = await mayAct(page);
        const focus = WINDOW_FOCUS.parse(await page.ask('window.__fdAssistant.focused()'));
        if (focus.none) throw new Refused('nothing has the keyboard. Click a field first');
        if (focus.protected) {
          throw new Refused(
            `${focus.name || 'what has the keyboard'} is not the Assistant's to type into`,
          );
        }
        stillMine(mine);
        // Text only: nothing in it can act as a key.
        // biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
        const text = args.text.replace(/[\u0000-\u001f\u007f]/g, '');
        // The page listens for no char event, so none is counted: this only tells it that main
        // drives now, so the user's own input meanwhile stops the Assistant (#494).
        await page.ask("window.__fdAssistant.expect('char', 0)");
        stillMine(mine);
        driving();
        for (const char of text) page.input({ type: 'char', keyCode: char });
        return {
          ok: true,
          text: `Typed ${[...text].length} characters into ${focus.name || 'the focused field'}.`,
        };
      }
      case 'window_key': {
        const args = checked(WINDOW_INPUTS.window_key, request.args);
        const page = pageOf(args.window);
        const mine = await mayAct(page);
        const focus = WINDOW_FOCUS.parse(await page.ask('window.__fdAssistant.focused()'));
        if (focus.protected) {
          throw new Refused(
            `${focus.name || 'what has the keyboard'} is not the Assistant's to press keys on`,
          );
        }
        // Shift is for Shift+Tab only: with nothing else it cannot make an app hotkey.
        if (args.shift && args.key !== 'Tab') throw new Refused('Shift goes with Tab only');
        stillMine(mine);
        const event = { keyCode: WINDOW_KEYS[args.key], modifiers: args.shift ? ['shift'] : [] };
        await page.ask("window.__fdAssistant.expect('keydown')");
        stillMine(mine);
        driving();
        page.input({ type: 'keyDown', ...event });
        const char = WINDOW_KEY_CHARS[args.key];
        if (char) page.input({ type: 'char', keyCode: char });
        page.input({ type: 'keyUp', ...event });
        return { ok: true, text: `Pressed ${args.shift ? 'Shift+' : ''}${args.key}.` };
      }
      case 'window_scroll': {
        const args = checked(WINDOW_INPUTS.window_scroll, request.args);
        const page = pageOf(args.window);
        const mine = await mayAct(page);
        const spot = WINDOW_SPOT.parse(
          await page.ask(`window.__fdAssistant.at(${args.x}, ${args.y})`),
        );
        if (spot.protected)
          throw new Refused(`${spot.name || 'that part'} is not the Assistant's to scroll`);
        stillMine(mine);
        await page.ask("window.__fdAssistant.expect('wheel')");
        stillMine(mine);
        driving();
        page.input({ type: 'mouseWheel', x: args.x, y: args.y, deltaX: 0, deltaY: -args.dy });
        return { ok: true, text: `Scrolled by ${args.dy}.` };
      }
    }
  }

  return {
    handle(request) {
      const received = now();
      const answer = queue.then(async (): Promise<WindowAnswer> => {
        try {
          // It waited too long behind another: the daemon has told the Assistant it failed, so
          // doing it now would be an action nobody is waiting for.
          if (now() - received > REQUEST_FRESH_MS) {
            throw new Refused('the window was busy for too long. Look again, then try once more');
          }
          deadline = received + REQUEST_DEADLINE_MS;
          return { type: 'window-answer', id: request.id, ...(await act(request)) };
        } catch (err) {
          const text =
            err instanceof Refused
              ? `Not done: ${err.message}.`
              : err instanceof WrongArguments
                ? `Wrong arguments: ${err.message}.`
                : `The window could not do that: ${errorText(err)}`;
          return { type: 'window-answer', id: request.id, ok: false, text };
        }
      });
      queue = answer;
      return answer;
    },
    driving: () => drivingNow,
    interrupted() {
      turn++;
      pausedUntil = now() + USER_PAUSE_MS;
      drivingSeq++;
      drivingNow = false;
      deps.onDriving(false);
    },
  };
}
