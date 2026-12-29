// pnpm demo:drive: the scripted tour of the demo FlightDirector, driven over its DevTools port.
// It uses the instance `pnpm demo` started, or starts its own and stops it when the tour ends.
//
//   pnpm demo:drive                    the whole tour: a mission, then flights
//   pnpm demo:drive flights            only the named parts (mission, flights, assistant)
//   pnpm demo:drive --frames <folder>  also save every frame the page paints, with frames.txt
//                                      (an ffmpeg concat list) and markers.json, for a recording
//   pnpm demo:shots (--shots)          retake the README screenshots in docs/images (the mission's,
//                                      the flights', the Assistant's, and the phone's) from a
//                                      fresh instance
//
// Protocol input does not move the OS cursor, so the tour draws its own in the page.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  button,
  connect,
  DEMO_PORT,
  demoRunning,
  openSection,
  row,
  rowIs,
  sleep,
  withDemo,
  within,
} from './lib.mjs';

const args = process.argv.slice(2);
const shots = args.includes('--shots');
const framesDir = args.includes('--frames') ? args[args.indexOf('--frames') + 1] : null;
const parts = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--frames');
const images = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'docs',
  'images',
);
// The size of the mission screenshots in docs/images.
const SHOT = { width: 1384, height: 841 };
// The size of a recording (--frames), as the trailer in docs/images.
const CLIP = { width: 1384, height: 890 };
const GOAL = 'Add refunds: an API endpoint, a form on the order page, and docs for both.';

const t0 = Date.now();
const markers = [];
function mark(label) {
  markers.push({ label, t: (Date.now() - t0) / 1000 });
  console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s  ${label}`);
}

const CURSOR = `(() => {
  if (document.getElementById('demo-cursor')) return;
  const style = document.createElement('style');
  style.textContent = '#demo-cursor { position: fixed; left: 0; top: 0; z-index: 2147483647;' +
    ' pointer-events: none; transition: transform 450ms cubic-bezier(.3,.7,.2,1);' +
    ' filter: drop-shadow(0 1px 2px rgba(0,0,0,.6)); }';
  document.head.appendChild(style);
  const c = document.createElement('div');
  c.id = 'demo-cursor';
  c.innerHTML = '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M3 2 L3 18 L7.5 14 L10.5 20.5 L13 19.4 L10 13 L16 13 Z" fill="#fff" stroke="#0a0b0d" stroke-width="1.3" stroke-linejoin="round"/></svg>';
  document.body.appendChild(c);
})()`;

const terminal = (name) =>
  `[...document.querySelectorAll('.dv-groupview')].find((g) => [...g.querySelectorAll('.dv-tab')].some((t) => t.textContent.includes(${JSON.stringify(name)})))?.querySelector('.xterm-screen')`;
const finished = (name) => rowIs(name, 'done', 'idle');
// The phone's own cards; on the PC they are in the waiting view (#770).
const card = '.permission-card';
/** A group in Settings by its name, which stands over what is in it. */
const settingsGroup = (name) =>
  `[...document.querySelectorAll('.settings-group')].find((b) => b.firstElementChild?.textContent === ${JSON.stringify(name)})`;
// A landed mission folds to one line in the list, so look for the phase on either form.
const landed = "!!document.querySelector('.phase-landed')";
const blocked = "(document.querySelector('.mission-blocked')?.textContent ?? '')";

const assistantIdle =
  "!!document.querySelector('.assistant-list[data-running] .assistant-reply:not(.working)')";
const assistantSays = (text) =>
  `(document.querySelector('.assistant-list .assistant-reply')?.textContent ?? '').includes(${JSON.stringify(text)})`;

async function tour(cdp, demo) {
  const { js, waitFor, send } = cdp;
  if (!shots) await js(CURSOR);

  /** Clicks like a person: the cursor glides there first (not for screenshots). */
  async function click(expression, label) {
    const p = await cdp.center(expression, label);
    if (!shots) {
      await js(
        `document.getElementById('demo-cursor').style.transform = 'translate(${p.x - 3}px, ${p.y - 2}px)'`,
      );
      await sleep(550);
    }
    await cdp.clickAt(p);
    // The real pointer leaves at once (the drawn cursor stays), so no tooltip opens on what is
    // under it: a Recent folder's shows its full path, with the user's name in it.
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
    await sleep(200);
  }
  async function type(text) {
    if (shots) return send('Input.insertText', { text });
    for (const ch of text) {
      await send('Input.insertText', { text: ch });
      await sleep(25 + Math.random() * 30);
    }
  }
  async function enter() {
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }
  /** A pause for the viewer; screenshots do not need it. */
  const beat = (ms) => (shots ? undefined : sleep(ms));
  async function still(name) {
    if (!shots) return;
    // Off whatever was clicked last, so no tooltip (a row's shows its folder) is in the picture.
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: SHOT.width - 4,
      y: SHOT.height - 4,
    });
    // Let the terminals and the list finish painting.
    await sleep(1200);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(images, `${name}.png`), Buffer.from(data, 'base64'));
    console.log(`        saved docs/images/${name}.png`);
  }
  async function askAssistant(text) {
    await waitFor(assistantIdle, 'the Assistant to be ready', 30000);
    await click("document.querySelector('.assistant-ask input')", 'the box to ask the Assistant');
    await type(text);
    const ask = button('Ask', within('.assistant-ask'));
    await waitFor(`!(${ask})?.disabled`, 'Ask to be ready');
    await click(ask, 'Ask');
  }
  /** Opens the waiting view on the first card, allows it, and goes back to the board. */
  async function allow(label, shot) {
    await waitFor("!!document.querySelector('.waiting-line')", `${label}: its card`, 60000);
    await click("document.querySelector('.waiting-line')", 'the first line under Waiting on you');
    await waitFor("!!document.querySelector('.waiting-card')", 'the waiting view');
    // The view takes no click for a moment after a card comes up.
    await sleep(1000);
    await beat(1200);
    if (shot) await still(shot);
    await click(
      "[...document.querySelectorAll('.waiting-bar button')].find((b) => b.firstChild?.textContent.trim() === 'Allow')",
      'Allow',
    );
    await sleep(600);
    await beat(600);
    await click("document.querySelector('.waiting-view-head button')", 'Back to the board');
  }

  const steps = {
    async assistant() {
      mark('The Assistant, at the top of the list view');
      if (!(await js("!!document.querySelector('.list-view')"))) {
        await click(button('List'), 'the list view');
      }
      await waitFor(assistantIdle, 'the Assistant to start', 60000);
      await beat(1200);
      await askAssistant('What needs me?');
      await waitFor(assistantSays('are on the board'), "the Assistant's answer", 30000);
      mark('It reads the board and answers in the list');
      await beat(3500);
      await still('assistant');
      await askAssistant('Start a flight on billing-service for the credit note rounding');
      // What it asks opens in the ask window over the board, as well as on its card.
      const asks = '.ask-window .permission-card';
      await waitFor(`!!document.querySelector('${asks}')`, 'the ask window', 30000);
      mark('Past its limits, it asks you first');
      await beat(3000);
      await still('assistant-asks');
      await click(button('Allow', within('.ask-window')), 'Allow in the ask window');
      await waitFor(`!!(${row('credit-notes')})`, 'the credit-notes flight', 30000);
      mark('Allowed: the flight starts');
      await beat(1500);
      // The flight asks for a permission of its own. The shots leave it for the phone to answer.
      await waitFor(rowIs('credit-notes', 'needs-you'), 'credit-notes to need you', 60000);
      if (!shots) {
        await beat(1500);
        await allow('credit-notes');
        await waitFor(finished('credit-notes'), 'credit-notes to finish', 60000);
        mark('Done');
        await beat(2000);
        return;
      }

      // Settings, Assistant: Limited and Full, the warning before Full, and the Assistant log.
      await click(button('Settings'), 'Settings');
      await click(settingsGroup('Assistant'), 'Settings, Assistant');
      await click(
        "[...document.querySelectorAll('.settings label')].find((l) => l.textContent.includes('Full: let the Assistant act as me'))",
        'Full',
      );
      await waitFor(
        "!!document.querySelector('.assistant-full-confirm')",
        'the warning before Full',
      );
      await js(
        "document.querySelector('.assistant-full-confirm').scrollIntoView({ block: 'center' })",
      );
      await still('settings-assistant');
      await click(button('Cancel', within('.assistant-full-confirm')), 'Cancel');
      await click(button('Assistant log', within('.page-tabs')), 'the Assistant log tab');
      await click(button('Show the log', within('.settings')), 'Show the log');
      await waitFor("!!document.querySelector('.assistant-log li')", 'the Assistant log');
      await still('assistant-log');
      await click(button('Close', within('.settings')), 'Close Settings');
    },

    async phone() {
      if (!demo?.tools)
        throw new Error('The phone part needs pnpm demo:shots (a stand-in tailscale).');
      mark('Device access: Settings, Devices, a pairing code, and the phone page');
      await click(button('Settings'), 'Settings');
      await click(settingsGroup('Devices and apps'), 'Settings, Devices');
      await click(
        "[...document.querySelectorAll('.phone-settings label')].find((l) => l.textContent.includes('Turn on device access'))",
        'Turn on device access',
      );
      const setUp = button('Set up for me', within('.phone-settings'));
      await waitFor(`(${setUp}) && !(${setUp}).disabled`, 'Set up for me');
      await click(setUp, 'Set up for me');
      await waitFor(
        "(document.querySelector('.phone-settings')?.textContent ?? '').includes('Tailscale sends')",
        'the stand-in Tailscale to serve the phone port',
      );
      const pair = button('Pair a device', within('.phone-settings'));
      await waitFor(`(${pair}) && !(${pair}).disabled`, 'Pair a device');
      await click(pair, 'Pair a device');
      await waitFor("!!document.querySelector('.phone-qr')", 'the pairing code');
      // The address the code holds, read from the page: it works once, and the phone below uses
      // it, so the code in the picture no longer works.
      const pairUrl = await js(`(() => {
        const qr = document.querySelector('.phone-qr');
        let f = qr[Object.keys(qr).find((k) => k.startsWith('__reactFiber'))];
        while (f && !f.memoizedProps?.url) f = f.return;
        return f?.memoizedProps.url ?? null;
      })()`);
      if (!pairUrl) throw new Error('Could not read the pairing address.');
      await still('settings-phone');
      const port = readFileSync(path.join(demo.tools, 'serve-port.txt'), 'utf8').trim();
      const local = `http://127.0.0.1:${port}/${new URL(pairUrl).hash}`;
      await withPhone(demo, async (phone) => {
        await phone.send('Page.navigate', { url: local });
        await phone.click(button('Pair this device'), 'Pair this device');
        await waitFor(
          `!!${button('Allow', within('.phone-pairing'))}`,
          'the phone at the PC',
          30000,
        );
        await click(button('Allow', within('.phone-pairing')), 'Allow the phone');
        await click(button('Close', within('.settings')), 'Close Settings');
        await phone.waitFor(
          "!!document.querySelector('.flight-row')",
          'the board on the phone',
          30000,
        );
        await phone.waitFor(`!!document.querySelector('${card}')`, 'the card on the phone', 30000);
        await sleep(1500);
        await phone.shot('phone');
        await phone.click(button('Allow', within(card)), 'Allow on the phone');
      });
      await waitFor(finished('credit-notes'), 'credit-notes to finish', 60000);
    },

    async flights() {
      mark('The board: a saved launch and Recent in the flight list');
      await beat(1500);
      mark('One flight: storefront-web from Recent');
      await waitFor(openSection('Recent'), 'Recent to open');
      await click(button('storefront-web'), 'storefront-web in Recent');
      await waitFor(rowIs('storefront-web', 'idle'), 'storefront-web to be idle');
      await click(terminal('storefront-web'), 'the storefront-web tile');
      await type('Show an empty state in the cart drawer');
      await enter();
      await waitFor(rowIs('storefront-web', 'working'), 'storefront-web to be working');
      mark('Working');
      await waitFor(finished('storefront-web'), 'storefront-web to finish', 40000);
      mark('Done');
      await beat(1200);

      mark('Four more: the Morning saved launch, one click');
      await waitFor(openSection('Saved launches'), 'Saved launches to open');
      await click(button('Morning'), 'the Morning saved launch');
      await waitFor(rowIs('billing-service', 'needs-you'), 'billing-service to need you', 60000);
      mark('billing-service needs you: red, with a card under Waiting on you');
      await beat(2000);
      await still('board');
      await allow('billing-service');
      mark('Allowed on the card');
      const morning = ['deploy-cli', 'docs-site', 'mobile-app', 'billing-service'];
      await waitFor(morning.map(finished).join(' && '), 'the Morning flights to finish', 60000);
      await beat(1200);

      mark('Git panel: the worktree flight and its changes');
      // One tile, so the diff opens beside the flight's terminal at half the board.
      await click(button('1'), 'layout 1');
      await click(`(${row('mobile-app')})?.querySelector('.name')`, 'the mobile-app row');
      await click(button('Git', within('.panel-tabs')), 'the Git view');
      await waitFor(
        "(document.querySelector('.git-branch-name')?.textContent ?? '').includes('flight/dark-mode')",
        'the flight/dark-mode branch in the Git panel',
      );
      await click(
        "[...document.querySelectorAll('.git-files button')].find((b) => b.textContent.includes('theme.ts'))",
        'theme.ts in Changes',
      );
      mark('The diff of theme.ts');
      await beat(3000);
      await still('git');
      if (!shots) return;

      // The same diff in one column with only its changes (#445), then back as it was.
      await click(button('Inline'), 'Inline');
      await click(button('Hide unchanged'), 'Hide unchanged');
      await sleep(800);
      await still('diff-inline');
      await click(button('Hide unchanged'), 'Hide unchanged');
      await click(button('Side by side'), 'Side by side');

      // Save as launch... from a flight's row (#443): Launch opens filled in with it.
      await js(`(() => {
        const r = (${row('mobile-app')}).closest('li');
        const box = r.getBoundingClientRect();
        r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 40, clientY: box.top + 10 }));
      })()`);
      await click(
        "[...document.querySelectorAll('[role=\"menuitem\"]')].find((m) => m.textContent.includes('Save as launch'))",
        'Save as launch...',
      );
      await waitFor("!!document.querySelector('.settings.launch')", 'Launch, filled in');
      await click(
        'document.querySelector(\'.settings.launch input[placeholder="Name to save as"]\')',
        'Name to save as',
      );
      await type('Dark mode');
      await still('save-launch');
      await click(button('Close', within('.settings.launch')), 'Close Launch');

      // Only for the screenshots: the Files view with a file open, then the list view.
      const treeItem = (name) =>
        `[...document.querySelectorAll('.tree button')].find((b) => b.querySelector('.tree-name')?.textContent === ${JSON.stringify(name)})`;
      await click(button('4'), 'layout 4');
      await click(`(${row('mobile-app')})?.querySelector('.name')`, 'the mobile-app row');
      await click(button('Files', within('.panel-tabs')), 'the Files view');
      await click(treeItem('src'), 'src in the Files view');
      await click(treeItem('theme.ts'), 'theme.ts in the Files view');
      await waitFor("!!document.querySelector('.monaco-editor')", 'the editor');
      await still('files');
      await click(button('List'), 'the list view');
      await waitFor("!!document.querySelector('.list-view')", 'the list view');
      await still('list');
    },

    async mission() {
      mark('A mission: Launch, Mission, a repo, and a goal');
      await click(button('Launch'), 'Launch');
      await click(button('Mission', within('.launch-mode')), 'Mission');
      await click(button('orders-api', within('.mission-form')), 'orders-api in the mission form');
      await click("document.querySelector('.mission-form textarea')", 'the goal box');
      await type(GOAL);
      await beat(800);
      await click(button('Start mission', within('.mission-form')), 'Start mission');
      await waitFor("!!document.querySelector('.plan-card')", 'the plan card', 60000);
      mark('The Flight Director proposes a plan');
      await beat(2500);
      await still('mission-plan');
      await click(button('Approve', within('.plan-card')), 'Approve');
      mark('Approved: the crew starts');
      await allow('the member api', 'mission-permission');
      mark('A member needed a permission: allowed on its card');
      // Any later card is allowed too, so the tour never stalls.
      const end = Date.now() + 120000;
      while (!(await js(landed))) {
        const why = await js(blocked);
        if (why || Date.now() > end) throw new Error(`The mission did not land. ${why}`);
        if (await js("!!document.querySelector('.waiting-line')")) await allow('a member');
        await sleep(300);
      }
      mark('Landed on main');
      await beat(1200);
      // Two tall tiles, so the mission view has room for the goal, the crew, and the log.
      await click(button('2'), 'layout 2');
      await click("document.querySelector('.mission-open')", 'the mission name');
      await waitFor("!!document.querySelector('.mission-panel .mission-log')", 'the mission view');
      // The side panel's Git view has to finish reading the focused member's worktree.
      await waitFor(
        "![...document.querySelectorAll('.git-note')].some((p) => p.textContent === 'Reading the repository...')",
        'the Git view',
      );
      mark('The mission view: the goal, the crew, and the log');
      await still('mission-view');
      await beat(3000);
      // The flights come next, on a board without the mission's view and members: both are
      // closed (the Director stays, under the mission's one-line heading).
      await js(
        "[...document.querySelectorAll('.dv-tab')].find((t) => t.textContent.includes('Mission'))?.querySelector('.dv-default-tab-action')?.click()",
      );
      // Close mission is in the mission heading's menu (#668).
      await js("document.querySelector('.constellation-head .row-more')?.click()");
      await sleep(200);
      await js(
        "[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.trim() === 'Close mission')?.click()",
      );
      await sleep(500);
    },
  };

  let recording = Boolean(framesDir);
  const frames = [];
  if (framesDir) mkdirSync(path.join(framesDir, 'frames'), { recursive: true });
  const recorder = (async () => {
    while (recording) {
      const t = Date.now();
      const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 92 });
      const name = `f${String(frames.length + 1).padStart(5, '0')}.jpg`;
      writeFileSync(path.join(framesDir, 'frames', name), Buffer.from(data, 'base64'));
      frames.push({ name, t: t / 1000, at: (t - t0) / 1000 });
      await sleep(Math.max(0, 90 - (Date.now() - t)));
    }
  })();
  try {
    if (shots || framesDir) {
      // The page at a fixed size and scale, whatever the window and the display are.
      await send('Emulation.setDeviceMetricsOverride', {
        ...(shots ? SHOT : CLIP),
        deviceScaleFactor: 1,
        mobile: false,
      });
    }
    // The mission goes first: its form offers the most recent repos, and the flights add more.
    const all = ['mission', 'flights', 'assistant'];
    for (const part of shots ? [...all, 'phone'] : parts.length === 0 ? all : parts) {
      if (!steps[part]) throw new Error(`No part named ${part}. Parts: ${Object.keys(steps)}.`);
      await steps[part]();
    }
  } finally {
    recording = false;
    await recorder.catch(() => undefined);
    if (framesDir && frames.length > 0) {
      const list = frames.map((f, i) => {
        const shown = Math.max(0.01, (frames[i + 1]?.t ?? f.t + 1.5) - f.t);
        return `file 'frames/${f.name}'\nduration ${shown.toFixed(3)}`;
      });
      list.push(`file 'frames/${frames.at(-1).name}'`);
      writeFileSync(path.join(framesDir, 'frames.txt'), `${list.join('\n')}\n`);
      writeFileSync(path.join(framesDir, 'markers.json'), `${JSON.stringify(markers, null, 2)}\n`);
      // Each frame's time on the same clock as the markers, for cutting clips (media.mjs).
      writeFileSync(
        path.join(framesDir, 'frames.json'),
        `${JSON.stringify(frames.map(({ name, at }) => ({ name, at })))}\n`,
      );
      console.log(`${frames.length} frames in ${framesDir}`);
    }
  }
}

/** Where a Chromium browser is, for the phone page: Edge, which every Windows has, or Chrome. */
function browserPath() {
  const dirs = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean);
  for (const dir of dirs) {
    for (const exe of [
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
    ]) {
      const full = path.join(dir, ...exe);
      if (existsSync(full)) return full;
    }
  }
  throw new Error('The phone shot needs Edge or Chrome.');
}

// A phone, as Tailscale Serve would present one: the login header Serve adds (a made-up demo
// login, never a real one), a phone's size and touch, and an iPhone's user agent.
const PHONE = { width: 390, height: 844 };
const PHONE_LOGIN = 'phone-user@example.com';
const PHONE_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/** Runs `fn` with a headless browser that plays a phone, on its own profile in the demo folder. */
async function withPhone(demo, fn) {
  const port = DEMO_PORT + 3;
  const browser = spawn(
    browserPath(),
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${path.join(demo.root, 'phone-browser')}`,
      '--no-first-run',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  try {
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        target = list.find((t) => t.type === 'page');
      } catch {
        // Not up yet.
      }
      if (!target) await sleep(200);
    }
    if (!target) throw new Error('The headless browser did not start.');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('Could not connect to the headless browser.'));
    });
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      const waiting = pending.get(msg.id);
      if (!waiting) return;
      pending.delete(msg.id);
      if (msg.error) waiting.reject(new Error(msg.error.message));
      else waiting.resolve(msg.result);
    };
    const send = (method, params = {}) => {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    };
    const js = async (expression) =>
      (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))
        .result.value;
    const waitFor = async (expression, label, timeout = 30000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        if (await js(expression).catch(() => false)) return;
        await sleep(150);
      }
      const shown = await js("document.body?.innerText.slice(0, 400) ?? ''").catch(() => '');
      throw new Error(
        `Timed out after ${timeout / 1000} s waiting for ${label} on the phone. It shows: ${shown}`,
      );
    };
    const click = async (expression, label) => {
      await waitFor(`!!(${expression})`, label);
      await js(`(${expression}).click()`);
    };
    const shot = async (name) => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(images, `${name}.png`), Buffer.from(data, 'base64'));
      console.log(`        saved docs/images/${name}.png`);
    };
    await send('Network.enable');
    await send('Network.setExtraHTTPHeaders', { headers: { 'Tailscale-User-Login': PHONE_LOGIN } });
    await send('Emulation.setUserAgentOverride', { userAgent: PHONE_AGENT });
    await send('Emulation.setDeviceMetricsOverride', {
      ...PHONE,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    try {
      await fn({ send, js, waitFor, click, shot });
    } finally {
      ws.close();
    }
  } finally {
    browser.kill();
  }
}

// Paths show in the shots and recordings (an "Assistant asks" card names its folder): the temp
// folder would put the user's account name in them, so the demo goes at the drive's root.
if (shots || framesDir) process.env.FD_DEMO_TMP ??= path.parse(images).root;

try {
  if (shots) {
    await withDemo(DEMO_PORT + 1, { assistant: true, tailscale: true }, tour);
  } else if (await demoRunning(DEMO_PORT)) {
    const cdp = await connect(DEMO_PORT);
    try {
      await tour(cdp);
    } finally {
      cdp.close();
    }
  } else {
    await withDemo(DEMO_PORT, { assistant: true }, tour);
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
