// The demo board: a small, scripted copy of FlightDirector's own. No library, no network, nothing
// stored. The page places the parts with data-fd="..." and this fills them, so the side list, the
// tiles, and the Assistant share one state wherever they sit. Every project here is made up.
(() => {
  const $ = (s, from = document) => [...from.querySelectorAll(s)];
  const parts = $('[data-fd]');
  if (!parts.length) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = (t) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

  // ---- The script. Seconds from the start; a line is [kind, text, dim part].
  const p = (t) => ['prompt', t];
  const think = (t) => ['think', t];
  const tool = (name, arg, result) => ['tool', name, arg, result];
  const say = (t) => ['say', t];
  const COMMAND = 'npm run migrate -- --env=local && npm test';
  const ASK_AT = 4;

  const script = () => [
    {
      id: 'deploy-cli',
      color: '#4ec9b0',
      lines: [
        p('Add a --dry-run flag to release'),
        think('Reading the release command...'),
        tool('Read', 'src/commands/release.ts', 'Read 120 lines'),
      ],
      next: [
        [2, tool('Update', 'src/commands/release.ts', 'Added 5 lines')],
        [10, tool('Bash', 'npm test', '22 passed')],
        [17, tool('Update', 'README.md', 'Added 4 lines')],
        [22, say('release --dry-run prints the plan and exits. Documented in the README.'), 'done'],
      ],
    },
    {
      id: 'docs-site',
      color: '#dcdcaa',
      lines: [
        p('Fix the links that still point at /guide'),
        think('Finding broken links...'),
        tool('Grep', '/guide/', 'Found 7 matches in 2 files'),
      ],
      next: [
        [5, tool('Update', 'docs/getting-started.md', 'Fixed 3 links')],
        [13, tool('Update', 'docs/deploy.md', 'Fixed 4 links')],
        [21, tool('Bash', 'npm run build', 'Built 42 pages, 0 broken links')],
        [27, say('Fixed 7 links that pointed at the old /guide paths.'), 'done'],
      ],
    },
    {
      id: 'mobile-app',
      color: '#c586c0',
      lines: [
        p('Add dark mode to the settings screen'),
        think('Planning dark mode for the settings screen...'),
        tool('Read', 'src/theme.ts', 'Read 64 lines'),
      ],
      next: [
        [3, tool('Update', 'src/theme.ts', 'Added 6 lines')],
        [15, tool('Update', 'src/screens/Settings.tsx', 'Added 3 lines')],
        [24, tool('Bash', 'npm test', '31 passed')],
        [32, say('Settings has a Theme option: System, Light, or Dark.'), 'done'],
      ],
    },
    {
      id: 'billing-service',
      color: '#ce9178',
      lines: [
        p('Fix the rounding drift on multi-line invoices'),
        think('Reproducing the rounding bug in invoices...'),
      ],
      next: [
        [1.5, tool('Read', 'src/invoice.ts', 'Read 88 lines')],
        [ASK_AT, ['ask', 'Update the local database, then run the tests'], 'needs-you'],
      ],
    },
  ];
  const AFTER = {
    allow: [
      [0, ['ok', 'Allowed (on its card)'], 'working'],
      [2, tool('Bash', 'npm run migrate', '3 migrations, 48 passed')],
      [5, tool('Update', 'src/invoice.ts', 'Added 3 lines')],
      [8, tool('Bash', 'npm test', '48 passed')],
      [10.5, say('Invoices round once, in cents, at the end. The 0.01 drift is gone.'), 'done'],
    ],
    deny: [
      [0, ['no', 'Denied (on its card)'], 'working'],
      [2, say('I will leave the database as it is.')],
      [4.5, tool('Update', 'src/invoice.ts', 'Added 3 lines')],
      [7.5, tool('Bash', 'npm test -- invoice', '31 passed')],
      [
        10,
        say(
          'Invoices round once, in cents. The migration has not run: start it when you are ready.',
        ),
        'done',
      ],
    ],
  };
  const CREDIT = {
    id: 'credit-notes',
    color: '#569cd6',
    lines: [
      p('Fix the rounding drift on credit notes, as on invoices'),
      think('Reading how invoices round now...'),
    ],
    next: [
      [2, tool('Read', 'src/creditNote.ts', 'Read 52 lines')],
      [6, tool('Update', 'src/creditNote.ts', 'Added 2 lines')],
      [10, tool('Bash', 'npm test', '49 passed')],
      [12.5, say('Credit notes round the same way as invoices.'), 'done'],
    ],
  };

  // ---- State
  let now,
    flights,
    active,
    assistant,
    playing = true,
    seen = new Set(),
    started = false;
  const get = (id) => flights.find((f) => f.id === id);
  const add = (f) => ({
    ...f,
    status: 'working',
    since: now,
    queue: f.next.map(([t, line, status]) => ({ at: now + t, line, status })),
  });
  function reset() {
    now = 0;
    flights = script().map(add);
    active = 'deploy-cli';
    assistant = {
      status: 'idle',
      since: 0,
      step: null,
      plan: [],
      reply: 'Ask me what needs you, or pick a question.',
      ask: false,
    };
    if (reduced) advance(ASK_AT);
  }

  function advance(dt) {
    now += dt;
    for (const f of flights) {
      while (f.queue[0]?.at <= now) {
        const { line, status } = f.queue.shift();
        f.lines = [...f.lines, line];
        if (status && status !== f.status) {
          f.status = status;
          f.since = now;
          if (status === 'needs-you') tell(`${f.id} needs you. It wants to run ${COMMAND}.`);
          if (status === 'done' && f.answered) tell(`${f.id} is done. ${line[1]}`);
        }
      }
    }
    while (assistant.plan[0]?.at <= now) assistant.plan.shift().run();
  }

  // ---- What the visitor does
  function answer(kind, reason) {
    const f = get('billing-service');
    if (f.status !== 'needs-you') return;
    f.answered = true;
    f.queue = AFTER[kind].map(([t, line, status]) => ({
      at: now + t,
      line: kind === 'deny' && t === 0 && reason ? ['no', `Denied: ${reason}`] : line,
      status,
    }));
    denying = false;
    advance(0);
    tell(
      kind === 'allow'
        ? 'Allowed. billing-service goes on.'
        : 'Denied. billing-service goes on without it.',
    );
    draw();
    refocus('cards');
  }

  const step = (text, run) => ({ text, run });
  function perform(question, steps) {
    if (assistant.plan.length || assistant.ask) return;
    Object.assign(assistant, { status: 'working', since: now, asked: question });
    let at = now;
    for (const s of steps) {
      const start = at;
      assistant.plan.push({
        at: start,
        run: () => {
          assistant.step = s.text;
          assistant.stepSince = start;
        },
      });
      at += 1.6;
      if (s.run) assistant.plan.push({ at, run: s.run });
    }
    playing = true;
    advance(0);
    draw();
  }
  const reply = (text) => {
    Object.assign(assistant, { status: 'done', since: now, step: null, reply: text });
    tell(`The Assistant: ${text}`);
  };
  const names = (list) => list.map((f) => f.id).join(', ');
  const by = (s) => flights.filter((f) => f.status === s);
  const QUESTIONS = {
    needs: () =>
      perform('What needs me?', [
        step('Reading your flights'),
        step('Reading the permission cards', () => {
          const [w, d] = [by('working'), by('done')];
          reply(
            [
              by('needs-you').length
                ? 'billing-service needs you: it wants to update its local database. Answer its card.'
                : 'Nothing needs you right now.',
              w.length && `Still working: ${names(w)}.`,
              d.length && `Finished: ${names(d)}.`,
            ]
              .filter(Boolean)
              .join(' '),
          );
        }),
      ]),
    today: () =>
      perform('Summarize today', [
        step('Reading your flights'),
        step('Checking what changed', () => {
          const d = by('done');
          reply(
            d.length
              ? d.map((f) => `${f.id}: ${f.lines.at(-1)[1]}`).join(' ')
              : `Nothing has finished yet. ${flights.length} flights are on the board.`,
          );
        }),
      ]),
    start: () =>
      perform('Start a flight on the credit notes', [
        step('Reading billing-service'),
        step('Starting 1 flight', () => {
          Object.assign(assistant, { ask: true, step: null, status: 'needs-you', since: now });
          tell('The Assistant asks you before it starts 1 flight.');
        }),
      ]),
  };
  function answerAsk(yes) {
    if (!assistant.ask) return;
    assistant.ask = false;
    if (yes) flights = [...flights, add(CREDIT)];
    reply(
      yes
        ? 'Started credit-notes in billing-service, accepting its edits as you allowed.'
        : 'Nothing was started: you said no.',
    );
    draw();
    refocus('assistant');
  }

  // ---- Drawing. Each part changes only when its own text does, so focus and scroll stay put.
  const dot = (s) => `<i class="fd-dot fd-${s}"></i>`;
  const word = (s) => (s === 'needs-you' ? 'needs you' : s);
  const LINE = {
    prompt: (l) => `<p class="fd-prompt"><b>&gt;</b> ${esc(l[1])}</p>`,
    think: (l) => `<p class="fd-think"><b>*</b> ${esc(l[1])}</p>`,
    tool: (l) =>
      `<p class="fd-tool"><i></i><b>${l[1]}</b>(${esc(l[2])})<span>${esc(l[3])}</span></p>`,
    say: (l) => `<p class="fd-say"><i></i>${esc(l[1])}</p>`,
    ok: (l) => `<p class="fd-ok">${esc(l[1])}</p>`,
    no: (l) => `<p class="fd-no">${esc(l[1])}</p>`,
    ask: (l) =>
      `<div class="fd-menu"><em>Permission</em>${esc(l[1])}<span>1. Yes</span><span>2. No</span></div>`,
  };
  let denying = false;
  const DRAW = {
    tile: (el) => {
      const id = el.dataset.flight;
      const f = get(id);
      el.hidden = !f;
      if (!f) return '';
      el.classList.toggle('is-red', f.status === 'needs-you');
      el.classList.toggle('is-active', id === active);
      el.classList.toggle('is-quiet', f.status === 'done');
      return `<header><span class="fd-tab" style="--c:${f.color}">${dot(f.status)}${id}</span><span class="fd-status fd-t-${f.status}">${word(f.status)}</span></header><div class="fd-term" tabindex="-1"><p class="fd-think"><b>*</b> <strong>Agent session</strong> (demo)</p>${f.lines.map((l) => LINE[l[0]](l)).join('')}${f.status === 'done' ? '<p class="fd-prompt"><b>&gt;</b></p>' : ''}</div>`;
    },
    cards: () => {
      const f = get('billing-service');
      if (f.status !== 'needs-you')
        return '<p class="fd-none" tabindex="-1">Nothing is waiting on you.</p>';
      return `<h3 class="fd-waiting">Waiting on you <span>1</span></h3><div class="fd-card" tabindex="0" role="group" aria-keyshortcuts="A D" aria-label="billing-service wants to use Bash. A to allow, D to deny."><div><button type="button" class="fd-link" data-do="show" data-id="billing-service">billing-service</button> wants to use Bash</div><code>${COMMAND.split(
        ' ',
      )
        .map((w) => `<span>${esc(w)}</span>`)
        .join(' ')}</code><p>Update the local database, then run the tests</p>${
        denying
          ? '<form><input aria-label="Why not (optional)" placeholder="Why not (optional)" maxlength="80"><button type="submit">Deny</button><button type="button" data-do="cancel">Cancel</button></form>'
          : '<div class="fd-buttons"><button type="button" class="fd-primary" data-do="allow">Allow</button><button type="button" data-do="deny">Deny...</button></div>'
      }</div>`;
    },
    count: (el) => {
      const n = by('needs-you').length + (assistant.ask ? 1 : 0);
      el.classList.toggle('is-red', n > 0);
      return n ? `${n} need${n === 1 ? 's' : ''} you` : 'Nothing needs you';
    },
    head: () =>
      `${dot(assistant.status)}<span class="fd-name">${MARK}Assistant</span><span class="fd-when">${assistant.ask ? 'asks you' : assistant.status}</span>`,
    reply: () =>
      assistant.step
        ? `<p class="fd-asked">${esc(assistant.asked)}</p><p>${esc(assistant.step)}, ${secs()}</p>`
        : `${assistant.asked ? `<p class="fd-asked">${esc(assistant.asked)}</p>` : ''}${assistant.ask ? '' : `<p class="fd-answer">${esc(assistant.reply)}</p>`}`,
    ask: () =>
      assistant.ask
        ? '<div class="fd-card" tabindex="-1" role="group" aria-label="The Assistant asks you: start 1 flight"><strong>Start 1 flight</strong><ul><li>It asks because the permission mode acceptEdits lets it do more without asking than your own default.</li><li>Flight 1: mode acceptEdits, in billing-service, named credit-notes, prompt: Fix the rounding drift on credit notes, as on invoices</li></ul><p>The Assistant says: Accepting its edits saves you a card for each file it changes.</p><div class="fd-buttons"><button type="button" class="fd-primary" data-do="ask-yes">Allow</button><button type="button" data-do="ask-no">Deny</button></div></div>'
        : '',
  };
  const MARK =
    '<svg viewBox="0 0 16 13" width="14" height="12" aria-hidden="true"><rect x=".7" y=".7" width="14.6" height="11.6" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m4 4 2.5 2.5L4 9M8 9h4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
  const secs = () => `${Math.max(0, Math.floor(now - assistant.stepSince))}\u00a0s`;

  function draw() {
    for (const el of parts) {
      const html = DRAW[el.dataset.fd]?.(el);
      if (html === undefined || el.fdHtml === html) continue;
      // A row that is redrawn keeps the focus it had.
      const held = el.contains(document.activeElement) ? document.activeElement.dataset : null;
      const typed = el.querySelector('input')?.value;
      el.innerHTML = el.fdHtml = html;
      if (typed && el.querySelector('input')) el.querySelector('input').value = typed;
      if (held?.do)
        $(`[data-do="${held.do}"]`, el)
          .find((b) => b.dataset.id === held.id)
          ?.focus({ preventScroll: true });
      const term = el.querySelector('.fd-term');
      if (term) term.scrollTop = term.scrollHeight;
    }
    const busy = Boolean(assistant.plan.length || assistant.ask);
    for (const b of $('[data-ask]')) b.setAttribute('aria-disabled', String(busy));
    for (const b of $('[data-do="stop"]')) b.hidden = !assistant.step;
    for (const b of $('[data-do="play"]')) b.textContent = playing ? 'Pause' : 'Play';
  }
  function refocus(part) {
    const el = parts.find(
      (e) => e.dataset.fd === (part === 'assistant' ? 'reply' : part) && e.offsetParent,
    );
    if (!el) return;
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  }
  let live;
  function tell(text) {
    if (live && started) live.textContent = text;
  }

  // ---- Input: one listener for every part.
  const DO = {
    allow: () => answer('allow'),
    deny: (b) => {
      const at = b.closest('[data-fd]');
      denying = true;
      draw();
      at.querySelector('input')?.focus({ preventScroll: true });
    },
    cancel: (b) => {
      const at = b.closest('[data-fd]');
      denying = false;
      draw();
      at.querySelector('.fd-card')?.focus({ preventScroll: true });
    },
    'ask-yes': () => answerAsk(true),
    'ask-no': () => answerAsk(false),
    show: (b) => {
      active = b.dataset.id;
      draw();
      $(`[data-fd="tile"][data-flight="${active}"]`)[0]?.scrollIntoView({ block: 'center' });
    },
    play: () => {
      playing = !playing;
      draw();
    },
    stop: () => {
      assistant.plan = [];
      reply('You stopped it.');
      draw();
      refocus('assistant');
    },
    again: () => {
      reset();
      denying = false;
      playing = true;
      draw();
      tell('The demo started over.');
    },
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-do], [data-ask]');
    if (b?.dataset.ask)
      return void (b.getAttribute('aria-disabled') !== 'true' && QUESTIONS[b.dataset.ask]());
    if (b) return void DO[b.dataset.do]?.(b);
    const tile = e.target.closest?.('[data-fd="tile"]');
    if (tile) {
      active = tile.dataset.flight;
      draw();
    }
  });
  document.addEventListener('submit', (e) => {
    if (!e.target.closest('[data-fd="cards"]')) return;
    e.preventDefault();
    answer('deny', e.target.querySelector('input').value.trim());
  });
  // As in the app: on the card itself, A allows and D opens Deny; Esc leaves the reason box.
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Escape' && denying && e.target.closest?.('.fd-card')) return DO.cancel(e.target);
    if (!e.target.matches?.('[data-fd="cards"] .fd-card')) return;
    const key = e.key.toLowerCase();
    if (key === 'a') {
      e.preventDefault();
      answer('allow');
    }
    if (key === 'd') {
      e.preventDefault();
      DO.deny(e.target);
    }
  });

  // ---- The clock runs only while a watched part is on screen, the tab shows, and Pause is off.
  const watch = new IntersectionObserver(
    (list) => {
      for (const i of list) {
        if (i.isIntersecting) seen.add(i.target);
        else seen.delete(i.target);
      }
    },
    { threshold: 0.15 },
  );
  // Answered from the card in the side list: it runs until that flight is done.
  const finishing = () => {
    const f = get('billing-service');
    return (
      f.answered &&
      f.status !== 'done' &&
      $('[data-fd="cards"][data-stays]').some((e) => e.offsetParent)
    );
  };
  setInterval(() => {
    if (!playing || document.hidden || !(seen.size || finishing())) return;
    advance(0.2);
    draw();
  }, 200);

  reset();
  document.documentElement.classList.add('demo-on');
  live = Object.assign(document.createElement('p'), { className: 'fd-live' });
  live.setAttribute('role', 'status');
  document.body.append(live);
  for (const el of $('[data-fd-watch]')) watch.observe(el);
  draw();
  started = true;
})();
