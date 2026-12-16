// The pinned actions check (#647): pnpm audit covers the npm packages, and this covers the actions
// the workflows pin by commit SHA. For each `uses: owner/repo@<sha> # vX.Y.Z` in
// .github/workflows it asks GitHub's public API (read-only) whether the tag in the comment still
// names that commit, whether a published advisory in the GitHub Advisory Database (ecosystem
// actions) covers that version, and whether a newer release exists. It exits non-zero on a
// mismatched pin or an advisory, and lists newer releases without failing: an update is made by
// hand, as for npm packages. The Dependency review workflow runs it daily.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Every pinned action in a workflow's text: `owner/repo[/path]@<40 hex> # vX.Y.Z`. */
export function pinnedActions(text, file) {
  const found = [];
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const m = line.match(
      /^\s*(?:-\s*)?uses:\s*([\w.-]+)\/([\w.-]+)(?:\/[\w./-]+)?@([0-9a-f]{40})\s*#\s*(v?\d+(?:\.\d+){0,2})\s*$/,
    );
    if (m) {
      found.push({ owner: m[1], repo: m[2], sha: m[3], tag: m[4], file, line: i + 1 });
    }
  }
  return found;
}

/** A `uses:` that is not pinned that way (a tag or a branch), which the check cannot vouch for. */
export function unpinnedUses(text, file) {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({ line, at: i + 1 }))
    .filter(({ line }) => /^\s*(?:-\s*)?uses:\s*[\w.-]+\/[\w.-]+/.test(line))
    .filter(({ line }) => !/@[0-9a-f]{40}\s*#\s*v?\d/.test(line))
    .map(({ line, at }) => `${file}:${at}: ${line.trim()}`);
}

/** A version as three numbers, or null: `v4`, `4.2`, and `v4.2.2` all read. */
export function parseVersion(text) {
  const m = String(text)
    .trim()
    .match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * Whether a version is in an advisory's vulnerable range, as the Advisory Database writes it:
 * comma-separated conditions such as `>= 1.0.0, < 1.2.3`, `< 4.1.7`, `<= 2.0.0`, or `= 1.0.0`.
 * A condition it cannot read counts as covering the version, so it fails toward a look by hand.
 */
export function inRange(version, range) {
  for (const part of String(range).split(',')) {
    const m = part.trim().match(/^(>=|<=|>|<|=)?\s*(\S+)$/);
    const bound = m ? parseVersion(m[2]) : null;
    if (!m || !bound) return true;
    const c = compareVersions(version, bound);
    const ok =
      m[1] === '>='
        ? c >= 0
        : m[1] === '<='
          ? c <= 0
          : m[1] === '>'
            ? c > 0
            : m[1] === '<'
              ? c < 0
              : c === 0;
    if (!ok) return false;
  }
  return true;
}

/** The advisories that cover this pinned action's version. */
export function coveringAdvisories(pin, advisories) {
  const version = parseVersion(pin.tag);
  const name = `${pin.owner}/${pin.repo}`.toLowerCase();
  return advisories.filter((a) =>
    (a.vulnerabilities ?? []).some(
      (v) =>
        v.package?.ecosystem === 'actions' &&
        String(v.package?.name ?? '').toLowerCase() === name &&
        (version === null || inRange(version, v.vulnerable_version_range ?? '')),
    ),
  );
}

async function api(url) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'flightdirector-actions-check',
    'x-github-api-version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com${url}`, { headers });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET ${url}: ${res.status} ${res.statusText}`);
  return res.json();
}

async function main() {
  const dir = path.join(root, '.github', 'workflows');
  const pins = [];
  const unpinned = [];
  for (const name of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    const text = readFileSync(path.join(dir, name), 'utf8');
    const file = path.join('.github', 'workflows', name);
    pins.push(...pinnedActions(text, file));
    unpinned.push(...unpinnedUses(text, file));
  }
  const failures = [...unpinned.map((u) => `not pinned by SHA with a version comment: ${u}`)];
  const newer = [];
  const seen = new Map();
  for (const pin of pins) {
    const key = `${pin.owner}/${pin.repo}@${pin.sha}#${pin.tag}`;
    if (seen.has(key)) continue;
    seen.set(key, true);
    const name = `${pin.owner}/${pin.repo}`;
    const where = `${pin.file}:${pin.line}`;
    const commit = await api(`/repos/${name}/commits/${encodeURIComponent(pin.tag)}`);
    if (!commit) failures.push(`${where}: ${name} has no ${pin.tag}`);
    else if (commit.sha !== pin.sha) {
      failures.push(`${where}: ${name} ${pin.tag} is ${commit.sha}, not the pinned ${pin.sha}`);
    }
    const advisories =
      (await api(
        `/advisories?ecosystem=actions&affects=${encodeURIComponent(name)}&per_page=100`,
      )) ?? [];
    for (const a of coveringAdvisories(pin, advisories)) {
      failures.push(
        `${where}: ${name} ${pin.tag} is covered by ${a.ghsa_id} (${a.severity}): ${a.summary}`,
      );
    }
    const latest = await api(`/repos/${name}/releases/latest`);
    const have = parseVersion(pin.tag);
    const now = latest ? parseVersion(latest.tag_name) : null;
    if (have && now && compareVersions(now, have) > 0) {
      newer.push(`${name} ${pin.tag} -> ${latest.tag_name} (${where})`);
    }
    console.log(`${name} ${pin.tag}: checked`);
  }
  if (newer.length > 0) {
    console.log('\nNewer releases (update by hand, pinned by SHA with the version comment):');
    for (const n of newer) console.log(`  ${n}`);
    for (const n of newer) console.log(`::warning::newer release: ${n}`);
  }
  if (failures.length > 0) {
    console.error('\nPinned actions that need a look:');
    for (const f of failures) console.error(`  ${f}`);
    process.exit(1);
  }
  console.log(
    `\n${seen.size} pinned actions: no advisory, and every pin matches its version comment.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`The pinned actions check could not run: ${err.message}`);
    process.exit(1);
  });
}
