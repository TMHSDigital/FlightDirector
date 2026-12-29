// Shared by the demo harness scripts: the demo repos and data in a temp folder, starting and
// stopping an isolated FlightDirector (launch.ps1), and a small DevTools protocol client built on
// Node's own fetch and WebSocket. See docs/SPEC.md, Demo harness.
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The DevTools port `pnpm demo` uses. Scripts that start their own instance use the next one. */
export const DEMO_PORT = Number(process.env.FD_DEMO_PORT ?? 9343);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The demo repos: [first commit, second commit], each a map of file to content. The scenarios in
// bin/scenarios.json add to these files, so the Git panel has changes to show.
const pkg = (name) =>
  `${JSON.stringify({ name, private: true, scripts: { test: 'vitest run' } })}\n`;
const REPOS = {
  'orders-api': {
    'src/middleware/auth.ts':
      'export function requireSession(token: string | undefined): boolean {\n  return Boolean(token);\n}\n',
    'src/middleware/index.ts': "export { requireSession } from './auth';\n",
    'src/routes/login.ts':
      'export interface LoginBody {\n  email: string;\n  password: string;\n}\n\nexport function login(body: LoginBody): boolean {\n  return body.email.length > 0 && body.password.length > 0;\n}\n',
  },
  'storefront-web': {
    'src/App.tsx': 'export function App() {\n  return <main>Storefront</main>;\n}\n',
    'src/components/CartDrawer.tsx':
      'export function CartDrawer({ items }: { items: string[] }) {\n  return (\n    <aside>\n      {items.map((item) => (\n        <p key={item}>{item}</p>\n      ))}\n    </aside>\n  );\n}\n',
  },
  'deploy-cli': {
    'src/index.ts': "export { release } from './commands/release';\n",
    'src/commands/release.ts':
      "export function release(args: string[]): string {\n  return ['releasing', ...args].join(' ');\n}\n",
  },
  'docs-site': {
    'docs/getting-started.md': '# Getting started\n\nInstall, then run `docs dev`.\n',
    'docs/deploy.md': '# Deploy\n\nPush to main and the site is built.\n',
  },
  'mobile-app': {
    'src/theme.ts': [
      "import { Platform } from 'react-native';",
      '',
      '// Spacing, in points, on a 4-point grid.',
      'export const space = {',
      '  xs: 4,',
      '  sm: 8,',
      '  md: 12,',
      '  lg: 16,',
      '  xl: 24,',
      '};',
      '',
      'export const radius = {',
      '  sm: 4,',
      '  md: 8,',
      '  lg: 14,',
      '};',
      '',
      'export const font = {',
      "  body: Platform.select({ ios: 'System', android: 'Roboto' }),",
      "  mono: Platform.select({ ios: 'Menlo', android: 'monospace' }),",
      '  size: { sm: 13, md: 15, lg: 18, xl: 24 },',
      '};',
      '',
      'export const light = {',
      "  background: '#ffffff',",
      "  surface: '#f4f5f7',",
      "  text: '#14171a',",
      "  muted: '#5b6470',",
      "  accent: '#2f6fed',",
      '};',
      '',
    ].join('\n'),
    'src/screens/Settings.tsx':
      'export function Settings() {\n  return <section>Settings</section>;\n}\n',
  },
  'billing-service': {
    'src/invoice.ts':
      'export interface Line {\n  amount: number;\n  quantity: number;\n}\n\nexport function total(lines: Line[]): number {\n  return lines.reduce((sum, l) => sum + l.amount * l.quantity, 0);\n}\n',
  },
};

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Demo',
  GIT_AUTHOR_EMAIL: 'demo@example.com',
  GIT_COMMITTER_NAME: 'Demo',
  GIT_COMMITTER_EMAIL: 'demo@example.com',
};

function git(cwd, ...args) {
  execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    env: GIT_ENV,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

function writeAll(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(dir, ...file.split('/'));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

/**
 * Makes a fresh temp folder with the demo repos (`repos`, each with two commits on main) and an
 * app data folder (`data`) holding Recent and one saved launch. The folder is under the OS temp
 * folder, or under FD_DEMO_TMP when set (a short path reads better in a recording). The
 * Assistant is turned off in its settings unless `assistant` is set. With `pageText` the terminals'
 * text is in the page, for a script to read, and not drawn with the graphics card (#774). With `tailscale`, a stand-in
 * tailscale.exe (tailscale.cs) is compiled into the demo's `tools` folder and put first on its
 * PATH, so device access can be shown without a real tailnet.
 */
export function createDemo({
  launches = morning,
  assistant = false,
  tailscale = false,
  pageText = false,
} = {}) {
  const root = mkdtempSync(path.join(process.env.FD_DEMO_TMP ?? os.tmpdir(), 'fd-demo-'));
  const repos = path.join(root, 'repos');
  const data = path.join(root, 'data');
  const repo = (name) => path.join(repos, name);
  for (const [name, files] of Object.entries(REPOS)) {
    const dir = repo(name);
    mkdirSync(dir, { recursive: true });
    // No template: no sample hooks, and nothing from the machine's own git setup.
    git(dir, 'init', '-q', '-b', 'main', '--template=');
    writeAll(dir, { 'README.md': `# ${name}\n\nA demo project.\n`, 'package.json': pkg(name) });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'chore: initial commit');
    writeAll(dir, files);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'feat: first version');
  }
  mkdirSync(data, { recursive: true });
  const json = (file, value) =>
    writeFileSync(path.join(data, file), `${JSON.stringify(value, null, 2)}\n`);
  json('recent.json', [repo('storefront-web'), repo('orders-api')]);
  json('launches.json', { launches: launches(repo) });
  // The Assistant would start with the app (docs/SPEC.md, Assistant). The tour, the screenshots,
  // the smoke test, and the load test are about the user's flights, so it is off unless asked for.
  const settings = {
    ...(assistant ? {} : { assistant: { enabled: false } }),
    ...(pageText ? { gpuTerminals: false } : {}),
  };
  if (Object.keys(settings).length > 0) json('settings.json', settings);
  // The note that introduces the Assistant on a first run is not part of the shots.
  if (assistant) json('layouts.json', { last: null, saved: [], assistantNoted: true });
  const tools = tailscale ? standInTailscale(root) : null;
  return { root, repos, data, tools };
}

/** Compiles tailscale.cs with the C# compiler every Windows has, into `root\tools`. */
function standInTailscale(root) {
  const tools = path.join(root, 'tools');
  mkdirSync(tools, { recursive: true });
  const windir = process.env.WINDIR ?? 'C:\\Windows';
  const csc = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!existsSync(csc)) throw new Error(`The stand-in tailscale needs ${csc}.`);
  execFileSync(
    csc,
    ['/nologo', `/out:${path.join(tools, 'tailscale.exe')}`, path.join(here, 'tailscale.cs')],
    { stdio: 'ignore' },
  );
  return tools;
}

/** The demo's saved launches, given where each repo is: four flights, one in a worktree. */
const morning = (repo) => [
  {
    name: 'Morning',
    flights: [
      {
        name: 'deploy-cli',
        repoPath: repo('deploy-cli'),
        prompt: 'Add a --dry-run flag to release',
        color: '#4ec9b0',
      },
      {
        name: 'docs-site',
        repoPath: repo('docs-site'),
        prompt: 'Fix the links that still point at /guide',
        color: '#dcdcaa',
      },
      {
        name: 'mobile-app',
        repoPath: repo('mobile-app'),
        prompt: 'Add dark mode to the settings screen',
        color: '#c586c0',
        worktree: { branch: 'flight/dark-mode' },
      },
      {
        name: 'billing-service',
        repoPath: repo('billing-service'),
        prompt: 'Fix the rounding drift on multi-line invoices',
        color: '#ce9178',
      },
    ],
  },
];

const answers = async (port) => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok;
  } catch {
    return false;
  }
};

/** Whether a demo instance is already listening on the DevTools port. */
export const demoRunning = (port) => answers(port);

/**
 * Starts an isolated FlightDirector on the demo's data folder with the stand-in claude first on
 * PATH, and resolves to the Electron pid once its DevTools port answers. Windows only.
 */
export async function startDemo(demo, port) {
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  if (process.platform !== 'win32') throw new Error('The demo harness runs on Windows only.');
  if (await answers(port)) {
    throw new Error(`Port ${port} is in use. Stop that instance, or set FD_DEMO_PORT.`);
  }
  const out = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(here, 'launch.ps1'),
      '-DataDir',
      demo.data,
      '-Port',
      String(port),
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        // launch.ps1 puts the stand-in claude in front of this.
        // (Windows spells the variable Path; a second spelling would be a second variable.)
        ...(demo.tools ? { [pathKey]: `${demo.tools}${path.delimiter}${process.env.PATH}` } : {}),
        // The stand-in shows paths under this folder without the part above it.
        FD_DEMO_ROOT: demo.repos,
        // A temp folder can sit inside a repo (a home folder under git): never look above ours.
        GIT_CEILING_DIRECTORIES: demo.root,
      },
    },
  );
  const pid = Number(out.trim().split(/\s+/).at(-1));
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`launch.ps1 gave no pid: ${out}`);
  demo.pid = pid;
  for (let i = 0; i < 150; i++) {
    if (await answers(port)) return pid;
    await sleep(200);
  }
  await stopDemo(demo);
  throw new Error(`FlightDirector did not open its DevTools port ${port} within 30 seconds.`);
}

/** Whether the instance started by startDemo is still running. */
export function demoAlive(demo) {
  try {
    process.kill(demo.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Stops the instance startDemo started (its whole process tree) and deletes the temp folder. */
export async function stopDemo(demo) {
  if (demo.pid) {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(demo.pid)], { stdio: 'ignore' });
    } catch {
      // Already gone.
    }
    demo.pid = undefined;
  }
  // The flights' processes take a moment to let go of their folders.
  for (let i = 0; existsSync(demo.root); i++) {
    try {
      rmSync(demo.root, { recursive: true, force: true });
    } catch (err) {
      if (i === 60) {
        console.error(`Could not delete ${demo.root}: ${err.message}`);
        return;
      }
      await sleep(500);
    }
  }
}

/**
 * The demo's daemon.log, after a failure: its last lines on stderr, and its logs folder copied to
 * FD_E2E_LOGS when that is set (CI uploads it). Never throws.
 */
function keepDaemonLog(demo) {
  try {
    const logs = path.join(demo.data, 'logs');
    const file = path.join(logs, 'daemon.log');
    if (existsSync(file)) {
      const tail = readFileSync(file, 'utf8').split(/\r?\n/).slice(-100).join('\n');
      console.error(`--- the last lines of daemon.log ---\n${tail}\n---`);
    }
    if (process.env.FD_E2E_LOGS && existsSync(logs)) {
      cpSync(logs, process.env.FD_E2E_LOGS, { recursive: true });
    }
  } catch (err) {
    console.error(`Could not keep daemon.log: ${err.message}`);
  }
}

/**
 * Creates a demo (`options` as for createDemo), starts it, runs `fn(cdp, demo)`, and always stops
 * it and deletes its folder.
 */
export async function withDemo(port, options, fn) {
  const demo = createDemo(options);
  const stop = () => void stopDemo(demo).then(() => process.exit(130));
  process.once('SIGINT', stop);
  let cdp;
  try {
    await startDemo(demo, port);
    cdp = await connect(port);
    return await fn(cdp, demo);
  } catch (err) {
    // The instance's own account of the failure, before its folder is deleted (#599).
    keepDaemonLog(demo);
    throw err;
  } finally {
    cdp?.close();
    process.off('SIGINT', stop);
    await stopDemo(demo);
  }
}

/** Connects to the board page of the instance on `port`, waiting for the page to load. */
export async function connect(port) {
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    page = targets.find((t) => t.type === 'page' && /index\.html$/.test(t.url.split('#')[0]));
    if (!page) await sleep(200);
  }
  if (!page) throw new Error(`No FlightDirector page on DevTools port ${port}.`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('Could not connect to the DevTools port.'));
  });
  let seq = 0;
  const pending = new Map();
  const send = (method, params = {}) => {
    const id = ++seq;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const waiting = pending.get(msg.id);
    if (!waiting) return;
    pending.delete(msg.id);
    if (msg.error) waiting.reject(new Error(msg.error.message));
    else waiting.resolve(msg.result);
  };
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? `page error in ${expression}`);
    }
    return r.result.value;
  };
  const waitFor = async (expression, label, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await js(expression)) return;
      await sleep(150);
    }
    throw new Error(`Timed out after ${timeout / 1000} s waiting for ${label}.`);
  };
  /** The middle of the element `expression` finds, once it is there and has a size. */
  const center = async (expression, label) => {
    const at = `(() => { const el = ${expression}; el?.scrollIntoView({ block: 'nearest' }); const b = el?.getBoundingClientRect(); return b?.width ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null; })()`;
    await waitFor(at, label);
    return js(at);
  };
  const clickAt = async (p) => {
    const base = { x: p.x, y: p.y, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  };
  const click = async (expression, label) => clickAt(await center(expression, label));
  await waitFor("!!document.querySelector('.flights-head')", 'the board');
  return { send, js, waitFor, center, clickAt, click, close: () => ws.close() };
}

// Page expressions shared by the tour and the smoke test.
/**
 * The element a selector finds, for `button(text, within(...))`. Until it is there, an element
 * that holds nothing, so a click waits for it: the dialogs load on first open (#635), and falling
 * back to the whole page clicked a sidebar button of the same name instead.
 */
export const within = (selector) =>
  `(document.querySelector(${JSON.stringify(selector)}) ?? document.createElement('i'))`;
export const button = (text, within = 'document') =>
  `[...${within}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)} && b.getBoundingClientRect().width)`;
/**
 * Opens the sidebar's section whose toggle starts with `name` (Saved launches, Recent), if it is
 * folded: they start folded while a flight runs (#666). True once it is open.
 */
export const openSection = (name) =>
  `(() => { const t = [...document.querySelectorAll('.section-toggle')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)})); if (t?.getAttribute('aria-expanded') === 'false') t.click(); return t?.getAttribute('aria-expanded') === 'true'; })()`;
export const row = (name) =>
  `[...document.querySelectorAll('.flight-row')].find((r) => r.querySelector('.name')?.textContent.trim() === ${JSON.stringify(name)})`;
export const rowIs = (name, ...statuses) =>
  `(() => { const r = ${row(name)}; return !!r && ${JSON.stringify(statuses)}.some((s) => r.classList.contains('row-' + s)); })()`;
