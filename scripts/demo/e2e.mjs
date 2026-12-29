// pnpm e2e: an end-to-end smoke test of the real app (Electron main, preload, the daemon process,
// PATH resolution of claude, the generated hook settings, and the UI), with the stand-in claude.
// Not part of `pnpm verify`. Windows only. Run `pnpm build` first.
//
// It starts its own isolated instance, starts a saved launch of three flights, and checks in the
// page that all reach done, and that two reach needs-you on the way: one is allowed on its card
// and one denied, and each tile says which it got, so an answer taken the wrong way fails (#402).
// A finished flight is put to sleep, which ends its claude, and a prompt from the list view wakes
// it with its conversation and goes in once (#641). Before that the board's connection is closed,
// as the PC's sleep does, and it has to come back by itself (#720).
// Then a mission on orders-api: its plan approved, its members' cards allowed, landed, and main
// moved forward fast-forward; and the Assistant at Limited answers a question from the board
// (#599). It exits non-zero on failure, and always stops its instance and deletes its temp folder.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { button, DEMO_PORT, openSection, row, rowIs, withDemo, within } from './lib.mjs';

const GOAL = 'Add refunds: an API endpoint, a form on the order page, and docs for both.';
// A landed mission folds to one line in the list, so look for the phase on either form.
const LANDED = "!!document.querySelector('.phase-landed')";
const BLOCKED = "(document.querySelector('.mission-blocked')?.textContent ?? '')";
const ASSISTANT_IDLE =
  "!!document.querySelector('.assistant-list[data-running] .assistant-reply:not(.working)')";
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim();

const FLIGHTS = ['storefront-web', 'billing-service', 'billing-denied'];
// Both run the billing-service scenario, which asks once.
const ALLOWED = 'billing-service';
const DENIED = 'billing-denied';
const REPO_OF = { 'billing-denied': 'billing-service', 'cache-question': 'storefront-web' };
// Asks one question menu (#637), answered on its question card in the app.
const ASKER = 'cache-question';

// Runs in the page: keeps every status each flight row has shown, since done turns to idle as
// soon as the flight is looked at.
const WATCH = `(() => {
  const statuses = ['starting', 'idle', 'working', 'needs-you', 'done', 'asleep', 'exited', 'error'];
  window.__seen = {};
  // Every line each tile has shown, by the name on its tab: a tile draws only the lines in view,
  // so a line can scroll out of a small tile before a check looks for it.
  window.__tileText = {};
  const note = () => {
    for (const g of document.querySelectorAll('.dv-groupview')) {
      const tab = g.querySelector('.dv-tab')?.textContent.trim();
      const rows = g.querySelector('.xterm-rows');
      if (!tab || !rows) continue;
      const seen = (window.__tileText[tab] ??= new Set());
      for (const line of rows.children) seen.add(line.textContent);
    }
    for (const r of document.querySelectorAll('.flight-row')) {
      const name = r.querySelector('.name')?.textContent.trim();
      const status = statuses.find((s) => r.classList.contains('row-' + s));
      if (!name || !status) continue;
      const seen = (window.__seen[name] ??= []);
      if (!seen.includes(status)) seen.push(status);
    }
  };
  new MutationObserver(note).observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'],
  });
  note();
})()`;
const saw = (name, status) =>
  `(window.__seen[${JSON.stringify(name)}] ?? []).includes(${JSON.stringify(status)})`;
// The line of one flight under Waiting on you, and its card in the waiting view (#770).
const lineOf = (name) =>
  `[...document.querySelectorAll('.waiting-line, .waiting-queue-line')].find((c) => c.textContent.includes(${JSON.stringify(name)}))`;
const cardOf = (name) =>
  `[...document.querySelectorAll('.waiting-card')].find((c) => c.querySelector('.waiting-who')?.textContent.includes(${JSON.stringify(name)}))`;
// The view takes no click for a moment after a card comes up, so none lands on the wrong one.
const SETTLE_MS = 1000;
// A button of that card, by the start of its label: the key that does the same stands after it.
const barButton = (label, name) =>
  `[...(${cardOf(name)}?.querySelectorAll('.waiting-bar button') ?? [])].find((b) => b.firstChild?.textContent.trim() === ${JSON.stringify(label)})`;
// Whether the terminal in this flight's tile (the group whose tab names it) has shown this.
const tileSays = (name, text) =>
  `Object.entries(window.__tileText).some(([tab, lines]) => tab.includes(${JSON.stringify(name)}) && [...lines].some((l) => l.includes(${JSON.stringify(text)})))`;

if (process.platform !== 'win32') {
  console.log('pnpm e2e runs on Windows only; skipped.');
  process.exit(0);
}

try {
  const smoke = (repo) => [
    {
      name: 'Smoke',
      flights: FLIGHTS.map((name) => ({
        name,
        repoPath: repo(REPO_OF[name] ?? name),
        prompt: 'Do the task',
      })),
    },
    // Started once the three are done, so its tile does not crowd theirs.
    {
      name: 'Question',
      flights: [
        { name: ASKER, repoPath: repo(REPO_OF[ASKER]), prompt: 'Ask me which database to use' },
      ],
    },
  ];
  await withDemo(
    DEMO_PORT + 1,
    { launches: smoke, assistant: true, pageText: true },
    async (cdp, demo) => {
      const step = async (label, expression) => {
        try {
          await cdp.waitFor(expression, label, 60000);
        } catch (err) {
          const seen = JSON.stringify(await cdp.js('window.__seen').catch(() => null));
          // What each tile showed, last lines first, so a failed tile check says what was there.
          const tiles = JSON.stringify(
            await cdp
              .js(
                `Object.fromEntries(Object.entries(window.__tileText).map(([tab, lines]) => [tab, [...lines].filter((l) => l.trim()).slice(-12)]))`,
              )
              .catch(() => null),
          );
          throw new Error(`${err.message} Statuses seen: ${seen} Tiles: ${tiles}`);
        }
        console.log(`ok  ${label}`);
      };
      await cdp.js(WATCH);
      await cdp.waitFor(openSection('Saved launches'), 'Saved launches to open');
      await cdp.click(button('Smoke'), 'the Smoke saved launch');
      for (const name of FLIGHTS) await step(`${name} is working`, saw(name, 'working'));
      for (const name of [ALLOWED, DENIED]) {
        await step(`${name} needs you`, saw(name, 'needs-you'));
        await step(`${name} is under Waiting on you`, `!!${lineOf(name)}`);
      }
      await cdp.click(lineOf(ALLOWED), `${ALLOWED} under Waiting on you`);
      await step(`${ALLOWED}'s card shows`, `!!${cardOf(ALLOWED)}`);
      await sleep(SETTLE_MS);
      await cdp.click(barButton('Allow', ALLOWED), `Allow on ${ALLOWED}'s card`);
      // Its card goes once answered, and the next one comes up by itself.
      await step(`${DENIED}'s card comes up next`, `!${cardOf(ALLOWED)} && !!${cardOf(DENIED)}`);
      await sleep(SETTLE_MS);
      // Deny... opens the reason box; its Deny sends the answer.
      await cdp.click(barButton('Deny...', DENIED), `Deny... on ${DENIED}'s card`);
      await cdp.click(barButton('Deny', DENIED), `Deny on ${DENIED}'s card`);
      await step('nothing waits any more', "!!document.querySelector('.waiting-none')");
      await cdp.click(
        "document.querySelector('.waiting-view-head button')",
        'Back to the tiles, from the waiting view',
      );
      await step(
        'the tiles are back',
        "!document.querySelector('.waiting-view') && !document.querySelector('.dock-hidden')",
      );
      // Each answer reached the flight it was meant for, as that answer.
      await step(
        `${ALLOWED}'s tile says it was allowed on its card`,
        `${tileSays(ALLOWED, 'Allowed (on its card)')} && !${tileSays(ALLOWED, 'Denied')}`,
      );
      await step(
        `${DENIED}'s tile says it was denied`,
        `${tileSays(DENIED, 'Denied')} && !${tileSays(DENIED, 'Allowed')}`,
      );
      for (const name of FLIGHTS) await step(`${name} is done`, saw(name, 'done'));

      // A question menu (#637): held as a question card, which also opens the ask window over the
      // board; answered there with the option picked, which closes it.
      await cdp.waitFor(openSection('Saved launches'), 'Saved launches to open');
      await cdp.click(button('Question'), 'the Question saved launch');
      await step(`${ASKER} needs you`, saw(ASKER, 'needs-you'));
      const questionCard = `([...document.querySelectorAll('.ask-window .question-card')].find((c) => c.textContent.includes(${JSON.stringify(ASKER)})) ?? document.createElement('i'))`;
      await step(`${ASKER}'s question card shows`, `!!${questionCard}.closest('.question-card')`);
      await cdp.js(
        `[...${questionCard}.querySelectorAll('label')].find((l) => l.textContent.startsWith('SQLite'))?.querySelector('input')?.click()`,
      );
      await cdp.click(button('Answer', questionCard), `Answer on ${ASKER}'s question card`);
      await step(
        `${ASKER}'s question card is answered, and the ask window closed`,
        `!${questionCard}.closest('.question-card') && !document.querySelector('.ask-window')`,
      );
      // Nothing typed in its tile, so only the card's answer let its turn go on to the end.
      await step(`${ASKER} is done`, saw(ASKER, 'done'));

      // The PC's sleep closes the board's connection (#720): closed here the same way, from the page's
      // own socket. The board says so, connects again by itself, and everything below works on it.
      const { result: proto } = await cdp.send('Runtime.evaluate', {
        expression: 'WebSocket.prototype',
      });
      const { objects } = await cdp.send('Runtime.queryObjects', {
        prototypeObjectId: proto.objectId,
      });
      await cdp.js('window.__sameBoard = true');
      const { result: closed } = await cdp.send('Runtime.callFunctionOn', {
        objectId: objects.objectId,
        functionDeclaration:
          'function () { const open = this.filter((s) => s.readyState === 1); for (const s of open) s.close(); return open.length; }',
        returnByValue: true,
      });
      if (closed.value !== 1) throw new Error(`The board has ${closed.value} open connections.`);
      await step(
        'the board says it is disconnected',
        "!!document.querySelector('.board-disconnected')",
      );
      await step(
        'the board connected again by itself',
        "!document.querySelector('.board-disconnected') && window.__sameBoard === true",
      );

      // Asleep (#641): its claude ends, its row stays; a prompt wakes it with --resume and is typed
      // once, which its count of turns says.
      const claudes = () =>
        Number(
          execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-Command',
              `@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*fake-claude.mjs*' -and $_.CommandLine -like '*${path.basename(demo.root)}*' }).Count`,
            ],
            { encoding: 'utf8', windowsHide: true },
          ).trim(),
        );
      const before = claudes();
      await cdp.js(
        `${row(ASKER)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }))`,
      );
      const item =
        "[...document.querySelectorAll('[role=menuitem]')].find((i) => i.textContent === 'Sleep')";
      await cdp.waitFor(`!!${item}`, "Sleep in the flight's menu");
      await cdp.js(`${item}.click()`);
      await step(`${ASKER} is asleep`, rowIs(ASKER, 'asleep'));
      await sleep(1500);
      const asleep = claudes();
      if (before > 0 && asleep !== before - 1) {
        throw new Error(`Asleep, but ${asleep} of ${before} stand-in claudes still run.`);
      }
      console.log(`ok  its claude ended (${before} ran, ${asleep} run now)`);
      await cdp.click(button('List'), 'the list view');
      await cdp.js(`document.querySelector('[aria-label="Send the prompt to ${ASKER}"]').click()`);
      await cdp.click("document.querySelector('.prompt-box textarea')", 'the prompt box');
      await cdp.send('Input.insertText', { text: 'And now the next step' });
      await cdp.click(button('Send to 1'), 'Send to 1');
      await cdp.js('window.__seen = {}');
      await step(`${ASKER} woke and works on the prompt`, saw(ASKER, 'working'));
      await step(`${ASKER} is done again`, saw(ASKER, 'done'));
      await cdp.click(button('List'), 'the list view');
      await cdp.waitFor("!document.querySelector('.list-view')", 'the tiles');
      await step(`${ASKER} has its conversation`, tileSays(ASKER, 'Conversation resumed'));
      await step(
        `${ASKER} got the prompt once`,
        `[...document.querySelectorAll('.dv-groupview')].some((g) => g.querySelector('.dv-tab')?.textContent.includes(${JSON.stringify(ASKER)}) && [...(g.querySelector('.xterm-rows')?.children ?? [])].filter((l) => l.textContent.includes('And now the next step')).length === 1)`,
      );

      // A mission (#599): started from the Launch dialog, its plan approved on the board, its
      // members' cards allowed, and landed, with the base moved forward fast-forward.
      const ordersApi = path.join(demo.repos, 'orders-api');
      const baseBefore = git(ordersApi, 'rev-parse', 'main');
      await cdp.click(button('Launch'), 'Launch');
      await cdp.click(button('Mission', within('.launch-mode')), 'Mission');
      await cdp.click(
        button('orders-api', within('.mission-form')),
        'orders-api in the mission form',
      );
      await cdp.click("document.querySelector('.mission-form textarea')", 'the goal box');
      await cdp.send('Input.insertText', { text: GOAL });
      await cdp.click(button('Start mission', within('.mission-form')), 'Start mission');
      await step('the Director proposes a plan', "!!document.querySelector('.plan-card')");
      await cdp.click(button('Approve', within('.plan-card')), 'Approve');
      const end = Date.now() + 180000;
      while (!(await cdp.js(LANDED))) {
        const why = await cdp.js(BLOCKED);
        if (why || Date.now() > end) throw new Error(`The mission did not land. ${why}`);
        // Clicked in the page, so a card answered or gone since the check is not waited on. The
        // view opens on the first card and stays; each click waits out its pause for a new card.
        await cdp.js(`(() => {
        const line = document.querySelector('.waiting-line');
        if (line) return line.click();
        const allow = [...document.querySelectorAll('.waiting-bar button')].find(
          (b) => b.firstChild?.textContent.trim() === 'Allow',
        );
        allow?.click();
      })()`);
        await sleep(SETTLE_MS);
      }
      await cdp.js("document.querySelector('.waiting-view-head button')?.click()");
      console.log('ok  the mission landed');
      const baseAfter = git(ordersApi, 'rev-parse', 'main');
      if (baseAfter === baseBefore) throw new Error('The mission landed but main did not move.');
      // Fast-forward only: the old base is an ancestor of the new one (exit 0).
      git(ordersApi, 'merge-base', '--is-ancestor', baseBefore, baseAfter);
      console.log('ok  main moved forward, fast-forward');

      // The Assistant at Limited (#599): its place in the list view opens, and it answers from the
      // board (the stand-in reads it with app_status).
      if (!(await cdp.js("!!document.querySelector('.list-view')"))) {
        await cdp.click(button('List'), 'the list view');
      }
      await step('the Assistant is ready', ASSISTANT_IDLE);
      await cdp.click(
        "document.querySelector('.assistant-ask input')",
        'the box to ask the Assistant',
      );
      await cdp.send('Input.insertText', { text: 'What needs me?' });
      const ask = button('Ask', within('.assistant-ask'));
      await step('Ask is ready', `!(${ask})?.disabled`);
      await cdp.click(ask, 'Ask');
      await step(
        'the Assistant answers from the board',
        "(document.querySelector('.assistant-list .assistant-reply')?.textContent ?? '').includes('are on the board')",
      );
    },
  );
  console.log('e2e passed');
} catch (err) {
  console.error(`e2e failed: ${err.message}`);
  process.exitCode = 1;
}
