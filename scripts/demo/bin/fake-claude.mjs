// A stand-in for `claude`, for the demo harness only (docs/SPEC.md, Demo harness). It draws a
// small agent transcript in the flight's terminal and posts the hook events Claude Code posts, so
// every status on the board comes from the real reducer. Tasks are scripted per repo in
// scenarios.json, and they edit files in the demo repo so the Git panel has changes to show.
// launch.ps1 puts this folder first on PATH for the demo instance; nothing else ever runs it.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Claude Code's sign-in (docs/SPEC.md, Signing in): `auth status --json` answers signed in, good
// for six more days, and `auth login` pretends to sign in. FD_DEMO_SIGNED_OUT=1 answers signed out.
const [verb, sub] = process.argv.slice(2);
if (verb === 'auth' && sub === 'status') {
  const out = process.env.FD_DEMO_SIGNED_OUT === '1';
  const ends = new Date(Date.now() + 6 * 24 * 3_600_000 + 3_600_000).toISOString();
  process.stdout.write(
    `${JSON.stringify(out ? { loggedIn: false, authMethod: 'none' } : { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: ends })}\n`,
  );
  process.exit(out ? 1 : 0);
}
if (verb === 'auth' && sub === 'login') {
  process.stdout.write('Opening your browser to sign in to Claude Code...\r\n');
  await new Promise((resolve) => setTimeout(resolve, 2500));
  process.stdout.write('Signed in. You can close this tile.\r\n');
  process.exit(0);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const scenarios = JSON.parse(readFileSync(path.join(here, 'scenarios.json'), 'utf8'));
const cwd = process.cwd();
let scenario = scenarios[path.basename(cwd)] ?? scenarios.default;
// A mission's Director runs the scripted plan; a member picks its scenario by its name.
let role = 'flight';
// --resume <id>: the same session again, at rest, as a flight that wakes gets it (#641).
const resumed = process.argv[process.argv.indexOf('--resume') + 1];
const resumes = process.argv.includes('--resume');
const session = resumes ? resumed : randomUUID();

const {
  FD_DAEMON_URL: url,
  FD_FLIGHT_ID: id,
  FD_TOKEN: token,
  FD_DEMO_ROOT: demoRoot,
} = process.env;
/**
 * POSTs JSON to the daemon as this flight, resolving to an answer with json(). node:http, not
 * fetch: fetch stops waiting for an answer after 300 seconds (undici's headersTimeout), while
 * Claude Code waits up to 600 on a held PermissionRequest and the daemon holds it 590 (#263), and
 * on a question a day (#678).
 */
const post = (route, body) =>
  new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      `${url}/${route}/${id}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ json: async () => JSON.parse(text) });
        });
      },
    );
    req.on('error', reject);
    req.end(data);
  });

// A transcript of the replies' token usage, as Claude Code keeps one, in the demo's own Claude
// config folder (launch.ps1 sets CLAUDE_CONFIG_DIR; never the user's own), so the board counts
// tokens (#611). Each turn adds one reply.
const configDir = process.env.CLAUDE_CONFIG_DIR;
const transcript = configDir ? path.join(configDir, 'projects', 'demo', `${session}.jsonl`) : null;
if (transcript) {
  mkdirSync(path.dirname(transcript), { recursive: true });
  appendFileSync(transcript, '');
}
function reply() {
  if (!transcript) return;
  const n = (min, span) => min + Math.floor(Math.random() * span);
  const usage = {
    input_tokens: n(800, 2400),
    output_tokens: n(600, 1800),
    cache_read_input_tokens: n(18_000, 30_000),
    cache_creation_input_tokens: n(2000, 4000),
  };
  appendFileSync(
    transcript,
    `${JSON.stringify({ type: 'assistant', message: { id: randomUUID(), usage } })}\n`,
  );
}

/** Posts a hook event as this flight and resolves to the daemon's answer ({} when it has none). */
async function hook(payload) {
  if (!url || !id || !token) return {};
  try {
    const res = await post('hooks', {
      session_id: session,
      ...(transcript ? { transcript_path: transcript } : {}),
      ...payload,
    });
    return await res.json().catch(() => ({}));
  } catch {
    return {};
  }
}

/** Calls a flightdirector MCP tool as this flight; resolves to its text and whether it failed. */
async function mcp(name, args = {}) {
  try {
    const res = await post('mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const body = await res.json();
    return {
      text: body.result?.content?.[0]?.text ?? body.error?.message ?? '',
      isError: Boolean(body.result?.isError || body.error),
    };
  } catch (err) {
    return { text: String(err), isError: true };
  }
}

const out = (s) => process.stdout.write(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const c = {
  dim: (s) => `\x1b[2m${s}\x1b[22m`,
  bold: (s) => `\x1b[1m${s}\x1b[22m`,
  orange: (s) => `\x1b[38;5;209m${s}\x1b[39m`,
  green: (s) => `\x1b[32m${s}\x1b[39m`,
  red: (s) => `\x1b[31m${s}\x1b[39m`,
  blue: (s) => `\x1b[38;5;75m${s}\x1b[39m`,
  gray: (s) => `\x1b[90m${s}\x1b[39m`,
};

function banner() {
  // The folder as the demo names it, without the temp folder above it.
  const shown = demoRoot ? path.relative(demoRoot, cwd) : path.basename(cwd);
  out('\x1b[2J\x1b[H');
  out(`${c.orange('✻')} ${c.bold('Agent session')} ${c.gray('(demo)')}\r\n`);
  out(c.gray(`  ${shown}\r\n\r\n`));
  if (resumes) out(`${c.gray('  Conversation resumed')}\r\n\r\n`);
}

/** How many rows of the prompt box are above the cursor's. */
let above = 0;

/**
 * The prompt box as Claude Code draws it, a rule above and one below with the cursor after the
 * text: FlightDirector looks for it before it types (#682).
 */
function promptLine(shown = '') {
  out(`${rule()}\r\n`);
  above = 0;
  drawInput(shown);
}

/** Under the box while it listens, as Claude Code's own footer says it. */
let footer = '';

/** A line over and under the box, on one row in a narrow tile too: the daemon finds the box by it. */
let ruled = 0;
const rule = () => {
  ruled = Math.min(48, (process.stdout.columns || 80) - 1);
  return c.gray('─'.repeat(ruled));
};

function drawInput(shown) {
  const cols = process.stdout.columns || 80;
  const at = 2 + shown.length;
  out(`${above ? `\x1b[${above}A` : ''}\r\x1b[J${c.bold('>')} ${shown}\r\n`);
  const under = footer ? `\r\n${c.orange('●')} ${footer}` : '';
  out(`${rule()}${under}`);
  out(`\x1b[${footer ? 2 : 1}A\x1b[${(at % cols) + 1}G`);
  above = Math.floor(at / cols);
}

/** The line as the box shows it: a long paste as one short line, not the whole text. */
const shownLine = () => (line.length > 240 ? `[Pasted text: ${line.length} characters]` : line);

function toolLine(name, target) {
  out(`${c.green('●')} ${c.bold(name)}${c.gray(`(${target})`)}\r\n`);
}

function edit(file, text) {
  const full = path.join(cwd, file);
  mkdirSync(path.dirname(full), { recursive: true });
  appendFileSync(full, text);
}

function git(...args) {
  const who = { NAME: 'Demo', EMAIL: 'demo@example.com' };
  const env = { ...process.env };
  for (const role of ['AUTHOR', 'COMMITTER']) {
    for (const [key, value] of Object.entries(who)) env[`GIT_${role}_${key}`] = value;
  }
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { env, encoding: 'utf8' });
}

/** Resolves when the user answers the prompt in the tile: 1 or Enter. */
function waitKey() {
  return new Promise((resolve) => {
    const on = (d) => {
      const s = d.toString();
      if (s.includes('1') || s.includes('\r')) {
        process.stdin.off('data', on);
        resolve();
      }
    };
    process.stdin.on('data', on);
  });
}

let busy = false;
let runs = resumes ? 1 : 0;
const finished = new Set();

/** The Director's scripted part: plan, start the crew once approved, merge it, and land. */
async function directorRun(prompt) {
  out('\r\n');
  await hook({ hook_event_name: 'UserPromptSubmit', prompt });
  await sleep(500);
  const plan = scenarios.director.plan;
  const names = plan.members.map((m) => m.name);
  const tool = async (name, args = {}) => {
    toolLine(`flightdirector - ${name}`, JSON.stringify(args).slice(0, 70));
    const r = await mcp(name, args);
    out(c.gray(`  ⎿  ${r.isError ? 'Error: ' : ''}${r.text.slice(0, 150)}\r\n`));
    await sleep(500);
    return r;
  };
  let summary = 'OK.';
  if (runs === 1) {
    out(`${c.orange('✻')} ${c.dim('Reading the repo to plan the crew...')}\r\n`);
    await sleep(1200);
    await tool('propose_plan', plan);
    summary = `I proposed a crew of ${names.length}: ${names.join(', ')}. Approve it in the app, or tell me what to change.`;
  } else if (prompt.includes('approved the plan')) {
    for (const n of names) await tool('start_member', { name: n });
    summary = 'The crew is started. I will merge each member as it finishes.';
  } else if (prompt.includes('wants changes to the plan')) {
    await tool('propose_plan', { ...plan, summary: 'Changed as you asked.' });
    summary = 'I proposed the changed plan.';
  } else if (prompt.includes('finished a turn')) {
    for (const n of names) if (prompt.includes(`] ${n} finished a turn`)) finished.add(n);
    summary = `Noted. Finished so far: ${[...finished].join(', ') || 'none'}.`;
    if (names.every((n) => finished.has(n))) {
      // Every member is done: merge each branch here, test, and land.
      const prefix = git('rev-parse', '--abbrev-ref', 'HEAD')
        .trim()
        .replace(/\/landing$/, '');
      for (const n of names) {
        const branch = `${prefix}/${n}`;
        await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash' });
        toolLine('Bash', `git merge ${branch}`);
        try {
          git('merge', '-q', '--no-ff', '-m', `Merge ${n}`, branch);
          out(c.gray('  ⎿  Merged\r\n'));
        } catch (err) {
          out(c.red(`  ⎿  ${String(err).slice(0, 120)}\r\n`));
        }
        await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
        await sleep(400);
      }
      toolLine('Bash', 'npm test');
      out(c.gray('  ⎿  14 passed\r\n'));
      await sleep(600);
      await tool('log', { text: `Merged ${names.join(', ')}; all 14 tests pass.` });
      const landed = await tool('land', {
        summary: 'Refunds: the endpoint, the form, and the docs.',
      });
      summary = landed.isError
        ? `Not landed yet: ${landed.text}`
        : 'Landed. The refunds work is on main, and the crew is cleaned up.';
    }
  }
  return summary;
}

/** A permission prompt: Claude Code's own in the tile, and the PermissionRequest hook. */
async function ask(step) {
  out(`\r\n${c.blue(`╭─ Permission ${'─'.repeat(30)}`)}\r\n`);
  out(`${c.blue('│')} ${step.ask}\r\n`);
  out(`${c.blue('│')}   ${c.bold('1.')} Yes\r\n${c.blue('│')}   2. No\r\n`);
  out(`${c.blue(`╰${'─'.repeat(43)}`)}\r\n`);
  await hook({
    hook_event_name: 'Notification',
    notification_type: 'permission_prompt',
    message: step.ask,
  });
  // Like Claude Code: the hook and the prompt in the tile both wait, and the first answer wins.
  // A hook answer with no decision leaves it to the tile.
  const call = {
    tool_name: step.tool ?? 'Bash',
    tool_input: { command: step.command ?? step.ask, description: step.ask },
  };
  const key = waitKey().then(() => ({ via: 'tile' }));
  // As Claude Code's own prompts do, unlike one a project's hook asks for (#609).
  const suggested = { permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] };
  const card = hook({ hook_event_name: 'PermissionRequest', ...call, ...suggested }).then((a) =>
    a.hookSpecificOutput?.decision ? { via: 'card', decision: a.hookSpecificOutput.decision } : key,
  );
  const first = await Promise.race([card, key]);
  if (first.decision?.behavior === 'deny') {
    out(c.red(`  Denied: ${first.decision.message}\r\n\r\n`));
    await sleep(500);
    return;
  }
  out(c.green(`  Allowed${first.via === 'card' ? ' (on its card)' : ''}\r\n\r\n`));
  await hook({ hook_event_name: 'PostToolUse', ...call });
  await sleep(500);
}

/**
 * A question menu (AskUserQuestion): Claude Code's own in the tile, and the PermissionRequest
 * hook the daemon holds as a question card (#637). The first answer wins.
 */
async function question(step) {
  const call = { tool_name: 'AskUserQuestion', tool_input: { questions: [step.question] } };
  await hook({ hook_event_name: 'PreToolUse', ...call });
  out(`\r\n${c.blue(`╭─ ${step.question.header ?? 'Question'} ${'─'.repeat(30)}`)}\r\n`);
  out(`${c.blue('│')} ${step.question.question}\r\n`);
  step.question.options.forEach((o, i) => {
    out(`${c.blue('│')}   ${c.bold(`${i + 1}.`)} ${o.label}\r\n`);
  });
  out(`${c.blue(`╰${'─'.repeat(43)}`)}\r\n`);
  const first = step.question.options[0]?.label ?? '';
  const key = waitKey().then(() => ({ via: 'tile', answer: first }));
  const card = hook({ hook_event_name: 'PermissionRequest', ...call }).then((a) => {
    const answers = a.hookSpecificOutput?.decision?.updatedInput?.answers;
    return answers ? { via: 'card', answer: answers[step.question.question] } : key;
  });
  const got = await Promise.race([card, key]);
  out(c.green(`  Answered${got.via === 'card' ? ' on its card' : ''}: ${got.answer}\r\n\r\n`));
  await hook({ hook_event_name: 'PostToolUse', ...call });
  await sleep(500);
}

/** One scripted task: its steps as tool calls, each with the hooks around it. */
async function taskRun(prompt, task) {
  out('\r\n');
  await hook({ hook_event_name: 'UserPromptSubmit', prompt });
  await sleep(600);
  for (const step of task.steps) {
    if (step.think) {
      out(`${c.orange('✻')} ${c.dim(step.think)}\r\n`);
      await sleep(step.ms ?? 900);
      continue;
    }
    if (step.ask) {
      await ask(step);
      continue;
    }
    if (step.question) {
      await question(step);
      continue;
    }
    // A mission member leaves a note on its board, through the daemon's MCP endpoint.
    if (step.note) {
      toolLine('flightdirector - post_note', step.note);
      await mcp('post_note', { text: step.note });
      await sleep(step.ms ?? 700);
      continue;
    }
    // Real Claude shows its Edit tool as "Update", and reports the file it wrote.
    const call = {
      tool_name: step.tool === 'Update' ? 'Edit' : step.tool,
      ...(step.edit ? { tool_input: { file_path: path.join(cwd, step.edit.file) } } : {}),
    };
    // Like Claude Code: the PreToolUse answer can refuse the call, with a reason it reads.
    const answer = await hook({ hook_event_name: 'PreToolUse', ...call });
    if (answer.hookSpecificOutput?.permissionDecision === 'deny') {
      out(`${c.red('●')} ${c.bold(step.tool)}${c.gray(`(${step.target})`)}\r\n`);
      out(c.red(`  ⎿  Refused: ${answer.hookSpecificOutput.permissionDecisionReason}\r\n`));
      await sleep(900);
      continue;
    }
    toolLine(step.tool, step.target);
    if (step.detail) out(c.gray(`  ⎿  ${step.detail}\r\n`));
    if (step.edit) edit(step.edit.file, step.edit.text);
    // A mission member commits its work on its branch, as its brief asks.
    if (step.commit) {
      git('add', '-A');
      git('commit', '-q', '-m', step.commit);
    }
    await sleep(step.ms ?? 1100);
    await hook({ hook_event_name: 'PostToolUse', ...call });
  }
  return task.summary;
}

/**
 * The Assistant (docs/SPEC.md, Assistant), which runs in the app data's `assistant` folder: it
 * reads the app with app_status and says what is running and what needs the user; asked to
 * start something, it starts a flight past its limits (an "Assistant asks" card); and when asked
 * to tidy up or close something it asks the user with a card and says what they answered.
 */
async function assistantRun(prompt) {
  await sleep(400);
  toolLine('flightdirector', 'app_status');
  const status = await mcp('app_status');
  if (status.isError) return `I could not read the app: ${status.text}`;
  const { flights, missions, cardsWaiting } = JSON.parse(status.text);
  // Window control: it looks at the app's window, and clicks a control it is asked to by name.
  const click = /^click (.+)$/i.exec(prompt.trim());
  if (click || /look at the window/i.test(prompt)) {
    toolLine('flightdirector', 'window_look');
    const look = await mcp('window_look');
    if (look.isError) return `I could not look at the window. ${look.text}`;
    const { controls } = JSON.parse(look.text);
    if (!click) return `I see ${controls.length} controls in the window.`;
    const wanted = controls.find((c) => c.name === click[1]);
    if (!wanted) return `There is no control named ${click[1]}.`;
    toolLine('flightdirector', 'window_click');
    const done = await mcp('window_click', { id: wanted.id });
    return done.text;
  }
  // A start past its limits (a looser permission mode than the user's own): the daemon puts it to
  // the user as an "Assistant asks" card, and the flight starts only if they allow it.
  if (/^start/i.test(prompt.trim()) && demoRoot) {
    toolLine('flightdirector', 'start_launch');
    const started = await mcp('start_launch', {
      flights: [
        {
          folder: path.join(demoRoot, 'billing-service'),
          name: 'credit-notes',
          prompt: 'Fix the rounding drift on credit notes, as on invoices',
          mode: 'acceptEdits',
        },
      ],
      why: 'Accepting its edits saves you a card for each file it changes.',
    });
    return started.isError
      ? `Nothing was started. ${started.text}`
      : 'Started credit-notes in billing-service, accepting its edits as you allowed.';
  }
  if (!/tidy|clos/i.test(prompt)) {
    // A flight with no name of its own goes by its folder's, as in the list.
    const mine = flights
      .filter((f) => f.role !== 'assistant')
      .map((f) => ({ ...f, name: f.name ?? path.basename(f.folder) }));
    const by = (status) => mine.filter((f) => f.status === status);
    const working = by('working');
    const finished = [...by('done'), ...by('idle')];
    const waiting = by('needs-you');
    const names = (list) => list.map((f) => f.name).join(', ');
    const lines = [
      `${mine.length} flights and ${missions.length} ${missions.length === 1 ? 'mission' : 'missions'} are on the board.`,
      waiting.length > 0 || cardsWaiting > 0
        ? `${names(waiting) || 'A flight'} needs you: answer its card at the top of the flight list.`
        : 'Nothing needs you right now.',
    ];
    if (working.length > 0) lines.push(`Working: ${names(working)}.`);
    if (finished.length > 0) lines.push(`Finished: ${names(finished)}.`);
    return lines.join(' ');
  }
  toolLine('flightdirector', 'ask_user');
  const answer = await mcp('ask_user', {
    what: 'Close the flights that have finished',
    why: 'They are done and only take room in the list.',
  });
  return answer.isError ? `Nothing was closed. ${answer.text}` : 'You allowed it.';
}

async function run(prompt) {
  busy = true;
  // As Claude Code does: the daemon then knows the prompt it typed arrived.
  await hook({ hook_event_name: 'UserPromptSubmit', prompt });
  if (path.basename(cwd) === 'assistant') role = 'assistant';
  if (runs === 0 && prompt.startsWith('You are the Flight Director')) role = 'director';
  const member = runs === 0 && /^You are (\S+), a member of a FlightDirector mission/.exec(prompt);
  if (member) scenario = scenarios[member[1]] ?? scenarios.default;
  // A first prompt that asks for one gets the question menu's task (pnpm e2e, #637).
  if (runs === 0 && prompt.startsWith('Ask me')) scenario = scenarios.question;
  runs++;
  const summary =
    role === 'director'
      ? await directorRun(prompt)
      : role === 'assistant'
        ? await assistantRun(prompt)
        : await taskRun(prompt, runs === 1 ? scenario : scenarios.followup);
  out(`\r\n${c.green('●')} ${summary}\r\n\r\n`);
  // Ready for input before Stop is posted: the daemon types a waiting note (a plan approved while
  // this turn ran) the moment the turn ends, which is before the hook's answer comes back.
  promptLine();
  busy = false;
  reply();
  await hook({ hook_event_name: 'Stop', last_assistant_message: summary });
  await statusLine();
}

/**
 * What Claude Code's status line gives its command after a reply on a claude.ai plan: the plan's
 * usage windows, which the generated settings post to the daemon (#640). Fixed demo values.
 */
async function statusLine() {
  if (!url || !id || !token) return;
  const at = (hours) => Math.floor(Date.now() / 1000) + hours * 3600;
  try {
    await post('status-line', {
      rate_limits: {
        five_hour: { used_percentage: 34, resets_at: at(2) },
        seven_day: { used_percentage: 61, resets_at: at(70) },
      },
    });
  } catch {
    // Not reported this turn, as when Claude Code's command fails.
  }
}

// Typed input: a bracketed paste from the daemon, or keys from the tile. Enter submits. Like
// Claude Code, a long paste (a mission's brief) shows as one short line, not the whole text.
const PASTE = { start: '\x1b[200~', end: '\x1b[201~' };
let line = '';
let pasted = null;

/**
 * Dictation (#698), when the generated settings turn it on: Space in the empty box starts it, words
 * appear as if spoken, and the next Space sends them (three or more, as Claude Code does). There is
 * no microphone in it. Esc drops the words; any other key ends it and leaves them.
 */
const given = process.argv[process.argv.indexOf('--settings') + 1];
const talks = (() => {
  try {
    const { voice } = JSON.parse(readFileSync(given, 'utf8'));
    return voice?.enabled === true && voice.mode === 'tap';
  } catch {
    return false;
  }
})();
const SPOKEN = 'Which of my flights need me right now'.split(' ');
let speech = null;

function listen() {
  let said = 0;
  footer = 'REC · tap to send';
  drawInput('');
  speech = setInterval(() => {
    if (said >= SPOKEN.length) return;
    line = SPOKEN.slice(0, ++said).join(' ');
    drawInput(line);
  }, 250);
}

function stopListening(keep) {
  clearInterval(speech);
  speech = null;
  footer = '';
  if (!keep) line = '';
  drawInput(line);
}

/** Takes typed characters; false once a line was submitted and the rest is dropped. */
function keys(text) {
  if (speech) {
    stopListening(text !== '\x1b');
    if (text === '\x1b') return true;
    if (text === ' ') {
      if (line.split(' ').length < 3) return true;
      text = '\r';
    }
  } else if (talks && text === ' ' && line === '') {
    listen();
    return true;
  }
  for (const ch of text) {
    if (ch === '\r') {
      const prompt = line.trim();
      line = '';
      // The box goes; the prompt stays above what follows.
      out('\r\n\x1b[J');
      if (prompt) void run(prompt);
      else promptLine();
      return false;
    }
    if (ch === '\x03') process.exit(0);
    if (ch === '\x7f' || ch === '\b') {
      if (line) {
        line = line.slice(0, -1);
        drawInput(shownLine());
      }
      continue;
    }
    if (ch >= ' ') {
      line += ch;
      drawInput(shownLine());
    }
  }
  return true;
}

process.stdin.setRawMode?.(true);
process.stdin.on('data', (d) => {
  if (busy) return;
  let rest = d.toString();
  while (rest) {
    const marker = pasted === null ? PASTE.start : PASTE.end;
    const at = rest.indexOf(marker);
    const text = at < 0 ? rest : rest.slice(0, at);
    rest = at < 0 ? '' : rest.slice(at + marker.length);
    if (pasted === null) {
      if (!keys(text)) return;
      if (at >= 0) pasted = '';
      continue;
    }
    pasted += [...text].filter((ch) => ch >= ' ').join('');
    if (at < 0) continue;
    line += pasted;
    drawInput(shownLine());
    pasted = null;
  }
});

banner();
promptLine();
// Claude Code draws its box again when its tile changes size, as each one does when it opens.
process.stdout.on('resize', () => {
  if (busy) return;
  if (runs > (resumes ? 1 : 0)) {
    // Over the old one, whose lines wrapped if the tile got narrower.
    const cols = process.stdout.columns || 80;
    const up = Math.ceil(ruled / cols) + Math.floor((2 + shownLine().length) / cols);
    out(`\x1b[${up}A\r\x1b[J`);
  } else {
    banner();
  }
  promptLine(shownLine());
});
await sleep(400);
await hook({ hook_event_name: 'SessionStart', source: resumes ? 'resume' : 'startup' });
setInterval(() => {}, 1 << 30);
