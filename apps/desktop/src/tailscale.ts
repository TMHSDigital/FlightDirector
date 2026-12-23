// Tailscale Serve for device access (docs/SPEC.md, Device access). Electron main runs three fixed
// `tailscale` commands and no other: `serve status --json` (read-only), `serve --bg --https=8443
// http://127.0.0.1:<port>` to send the phone port's https to the daemon's phone listener, and
// `serve --https=8443 off` to stop that. Never Funnel, never another tailnet setting, always an
// argument array with no shell. The port is the one the daemon reports, never one a page names.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { PHONE_SERVE_PORT, type PhoneServeStatus } from '@fd/shared';

/** Where tailscale.exe is, or null: on PATH, else in its install folder. */
export async function findTailscale(
  env: Record<string, string | undefined>,
  exists: (file: string) => Promise<boolean>,
): Promise<string | null> {
  const candidates: string[] = [];
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (dir && path.isAbsolute(dir)) candidates.push(path.join(dir, 'tailscale.exe'));
  }
  if (env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, 'Tailscale', 'tailscale.exe'));
  for (const exe of candidates) {
    const full = path.resolve(exe);
    if (await exists(full)) return full;
  }
  return null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What `tailscale serve status --json` says about the phone port: whether its https goes to the
 * phone listener on `port` (and nowhere else), the address a phone opens, and whether Funnel is
 * on for it. Anything it cannot read counts as not serving.
 */
export function parseServeStatus(
  stdout: string,
  port: number | null,
): Pick<PhoneServeStatus, 'serving' | 'url' | 'funnel'> {
  const none = { serving: false, url: null, funnel: false };
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return none;
  }
  const web = isRecord(json) && isRecord(json.Web) ? json.Web : {};
  const funnels = isRecord(json) && isRecord(json.AllowFunnel) ? json.AllowFunnel : {};
  for (const [host, site] of Object.entries(web)) {
    const m = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+):(\d+)$/.exec(host);
    if (!m || Number(m[2]) !== PHONE_SERVE_PORT) continue;
    const handlers = isRecord(site) && isRecord(site.Handlers) ? site.Handlers : {};
    const paths = Object.keys(handlers);
    const root = handlers['/'];
    const proxy = isRecord(root) && typeof root.Proxy === 'string' ? root.Proxy : null;
    const ours =
      port !== null &&
      paths.length === 1 &&
      (proxy === `http://127.0.0.1:${port}` || proxy === `http://localhost:${port}`);
    return {
      serving: ours,
      url: ours ? `https://${m[1]}:${PHONE_SERVE_PORT}` : null,
      funnel: funnels[host] === true,
    };
  }
  return none;
}

/** The argument arrays of the two commands that change Serve, and the one that reads it. */
export const SERVE_STATUS_ARGS = ['serve', 'status', '--json'] as const;
export const serveOnArgs = (port: number): string[] => [
  'serve',
  '--bg',
  `--https=${PHONE_SERVE_PORT}`,
  `http://127.0.0.1:${port}`,
];
export const SERVE_OFF_ARGS = ['serve', `--https=${PHONE_SERVE_PORT}`, 'off'] as const;

export type RunTailscale = (
  exe: string,
  args: readonly string[],
) => Promise<{ ok: boolean; stdout: string; stderr: string }>;

/** Run tailscale.exe with an argument array, no shell, and a time limit. */
export const runTailscale: RunTailscale = (exe, args) =>
  new Promise((resolve) => {
    execFile(
      exe,
      [...args],
      { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => resolve({ ok: err === null, stdout, stderr }),
    );
  });

const firstLine = (text: string) => text.trim().split(/\r?\n/)[0]?.slice(0, 400) ?? '';

/**
 * Read Serve, after first turning the phone port on or off when `change` says so. `port` is the
 * phone listener's, from the daemon; with none there is nothing to point Serve at.
 */
export async function phoneServe(
  exe: string | null,
  port: number | null,
  change: 'on' | 'off' | null,
  run: RunTailscale = runTailscale,
): Promise<PhoneServeStatus> {
  if (!exe) return { installed: false, serving: false, url: null, funnel: false, error: null };
  let error: string | null = null;
  if (change === 'on' && port === null) {
    error = 'Device access is not on, so there is nothing to send a device to.';
  } else if (change) {
    const done = await run(exe, change === 'on' ? serveOnArgs(port as number) : SERVE_OFF_ARGS);
    if (!done.ok) error = firstLine(done.stderr || done.stdout) || 'tailscale did not answer';
  }
  const status = await run(exe, SERVE_STATUS_ARGS);
  if (!status.ok) {
    return {
      installed: true,
      serving: false,
      url: null,
      funnel: false,
      error: error ?? (firstLine(status.stderr) || 'tailscale did not answer'),
    };
  }
  return { installed: true, ...parseServeStatus(status.stdout, port), error };
}
