// pnpm update-app [x.y.z]: release the next patch version, or the given higher version (for
// example pnpm update-app 1.0.0), to the installed app.
//
// 1. Refuse to run on a branch other than main, or with uncommitted changes, so the release commit
//    is on main and holds only the version bump.
// 2. pnpm verify, then pnpm audit (audit-gate.mjs): stop on an advisory not accepted in
//    audit-check.mjs (#320).
//    pnpm outdated -r is listed too, for the next round of updates; it does not stop a release.
// 3. Set apps/desktop's version, commit it ("chore(release): x.y.z"), and tag the commit vx.y.z.
//    Neither is pushed.
// 4. Push with git push --follow-tags. The tag starts the Release workflow, which builds the
//    installer and update.json on GitHub's Windows runner, attests their provenance, and publishes
//    the GitHub release the installed app updates from. Nothing is packaged here, so a local build
//    can never replace the attested files.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changelogSection } from './release-notes.mjs';
import { releaseVersion } from './release-version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(r.stderr || `git ${args.join(' ')} failed`);
    process.exit(r.status ?? 1);
  }
  return r.stdout;
}

// pnpm is a .cmd shim on Windows, so it needs a shell. Every argument here is a fixed literal.
function pnpm(command) {
  console.log(`> pnpm ${command}`);
  const r = spawnSync(`pnpm ${command}`, { cwd: root, stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const pkgFile = path.join(root, 'apps', 'desktop', 'package.json');
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
// Checked before anything runs, so a mistyped version stops at once.
const next = releaseVersion(pkg.version, process.argv[2]);
if ('error' in next) {
  console.error(`Cannot release: ${next.error}.`);
  process.exit(1);
}

// Releases are cut from main only: a release commit and tag on another branch (a mission's
// worktree, say) would package work that is not on main.
const branch = git('branch', '--show-current').trim();
if (branch !== 'main') {
  console.error(
    `Cannot release: releases are made from main, and this checkout is on ${branch || 'no branch (detached HEAD)'}.`,
  );
  process.exit(1);
}

if (git('status', '--porcelain').trim() !== '') {
  console.error(
    'Commit or stash your changes first: the release commit should hold only the version bump.',
  );
  process.exit(1);
}

// A tag left by an earlier attempt would stop `git tag` after the release commit is already made.
const tag = `v${next.version}`;
const tagged = spawnSync('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { cwd: root });
if (tagged.status === 0) {
  console.error(
    `Cannot release: the tag ${tag} already exists. Delete it (git tag -d ${tag}) or release a higher version.`,
  );
  process.exit(1);
}

// The release notes come from CHANGELOG.md's section for this version: without one the Release
// workflow would stop after the tag is pushed (#422).
if (!changelogSection(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), next.version)) {
  console.error(
    `Cannot release: CHANGELOG.md has no "## ${next.version} (date)" section. Move the Unreleased entries under it, commit, then release.`,
  );
  process.exit(1);
}

pnpm('verify');

// Advisories pnpm knows of, less the accepted ones (the same gate pull requests get).
const gate = spawnSync(process.execPath, [path.join(root, 'scripts', 'audit-gate.mjs')], {
  cwd: root,
  stdio: 'inherit',
});
if (gate.status !== 0) {
  console.error('Cannot release: see the dependency advisories above.');
  process.exit(1);
}
console.log('> pnpm outdated -r (for information)');
spawnSync('pnpm outdated -r', { cwd: root, stdio: 'inherit', shell: true });

pkg.version = next.version;
writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
git('add', pkgFile);
git('commit', '-q', '-m', `chore(release): ${pkg.version}`);
git('tag', '-a', tag, '-m', `FlightDirector ${pkg.version}`);
console.log(`Committed chore(release): ${pkg.version} and tagged ${tag} (not pushed)`);

console.log(
  `\nPush it with git push --follow-tags. The Release workflow then builds, attests, and publishes ${tag}: installed apps update from that GitHub release.`,
);
