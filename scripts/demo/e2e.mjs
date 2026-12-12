// pnpm e2e: an end-to-end smoke test of the real app (Electron main, preload, the daemon process,
// PATH resolution of claude, the generated hook settings, and the UI), with the stand-in claude.
// Not part of `pnpm verify`. Windows only. Run `pnpm build` first.
//
// It starts its own isolated instance, starts a saved launch of three flights, and checks in the
// page that all reach done, and that two reach needs-you on the way: one is allowed on its card
// and one denied, and each tile says which it got, so an answer taken the wrong way fails (#402).
// It exits non-zero on failure, and always stops its instance and deletes its temp folder.
import { button, DEMO_PORT, withDemo } from './lib.mjs';

const FLIGHTS = ['storefront-web', 'billing-service', 'billing-denied'];
// Both run the billing-service scenario, which asks once.
const ALLOWED = 'billing-service';
const DENIED = 'billing-denied';
const REPO_OF = { 'billing-denied': 'billing-service' };

// Runs in the page: keeps every status each flight row has shown, since done turns to idle as
// soon as the flight is looked at.
const WATCH = `(() => {
  const statuses = ['starting', 'idle', 'working', 'needs-you', 'done', 'exited', 'error'];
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
// The permission card of one flight, by the name it shows.
const cardOf = (name) =>
  `([...document.querySelectorAll('.permission-card')].find((c) => c.textContent.includes(${JSON.stringify(name)})) ?? document.createElement('i'))`;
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
  ];
  await withDemo(DEMO_PORT + 1, { launches: smoke }, async (cdp) => {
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
    await cdp.click(button('Smoke'), 'the Smoke saved launch');
    for (const name of FLIGHTS) await step(`${name} is working`, saw(name, 'working'));
    for (const name of [ALLOWED, DENIED]) {
      await step(`${name} needs you`, saw(name, 'needs-you'));
      await step(`${name}'s card shows`, `!!${cardOf(name)}.closest('.permission-card')`);
    }
    await cdp.click(button('Allow', cardOf(ALLOWED)), `Allow on ${ALLOWED}'s card`);
    // Its card goes once answered, which moves the next one up: wait for that before clicking.
    await step(`${ALLOWED}'s card is answered`, `!${cardOf(ALLOWED)}.closest('.permission-card')`);
    // Deny... opens the reason box; its Deny sends the answer.
    await cdp.click(button('Deny...', cardOf(DENIED)), `Deny... on ${DENIED}'s card`);
    await cdp.click(button('Deny', cardOf(DENIED)), `Deny on ${DENIED}'s card`);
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
  });
  console.log('e2e passed');
} catch (err) {
  console.error(`e2e failed: ${err.message}`);
  process.exitCode = 1;
}
