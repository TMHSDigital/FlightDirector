// pnpm package: build FlightDirector Setup.exe (NSIS) and update.json in release/dist.
//
// 1. Build every workspace, from empty dist folders.
// 2. Stage a self-contained app in release/app: the desktop package with its production
//    dependencies (pnpm deploy copies the workspace packages in as real files) and the built UI.
// 3. Run electron-builder on that folder (config: scripts/electron-builder.json).
// 4. Write release/dist/update.json (version, installer, SHA-512, size), last and atomically.
//    The installer and update.json are attached to the version's GitHub release, which is where
//    the installed app takes updates from (docs/SPEC.md, Updates).
//
// The app is not packed into an asar archive: the daemon runs as its own Node process and
// node-pty loads native binaries, both simpler and sturdier with plain files.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KOFFI_WIN32_FILES, NODE_PTY_WIN32_FILES } from './node-pty-files.mjs';
import { writeNotices } from './notices.mjs';
import { updateManifest } from './release-notes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stage = path.join(root, 'release', 'app');
const out = path.join(root, 'release', 'dist');

// pnpm is a .cmd shim on Windows, so it needs a shell. Every argument here is a fixed literal.
function run(command) {
  console.log(`> ${command}`);
  const r = spawnSync(command, { cwd: root, stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// What dev runs (apps/desktop's electron) must be what ships (electron-builder's electronVersion,
// needed because deploy --prod drops devDependencies). Stop before building if they differ.
const devElectron = JSON.parse(
  readFileSync(path.join(root, 'apps', 'desktop', 'package.json'), 'utf8'),
).devDependencies?.electron;
const shippedElectron = JSON.parse(
  readFileSync(path.join(root, 'scripts', 'electron-builder.json'), 'utf8'),
).electronVersion;
if (devElectron !== shippedElectron) {
  console.error(
    `apps/desktop uses electron ${devElectron}, but scripts/electron-builder.json ships ${shippedElectron}. Make them match.`,
  );
  process.exit(1);
}

// Build from empty dist folders: tsc never deletes the output of a source file that is gone, and
// whatever is left in dist ships in the installer (#268).
for (const group of ['apps', 'packages']) {
  for (const entry of readdirSync(path.join(root, group), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      rmSync(path.join(root, group, entry.name, 'dist'), { recursive: true, force: true });
    }
  }
}
run('pnpm build');

// Keep release/dist: older installers stay beside the new one. Only the staging folder and the
// unpacked build are replaced.
rmSync(stage, { recursive: true, force: true });
rmSync(path.join(out, 'win-unpacked'), { recursive: true, force: true });
// --legacy: copy workspace dependencies without inject-workspace-packages. Hoisted: a flat
// node_modules with no symlinks, which an installer can carry as-is.
run('pnpm --filter @fd/desktop deploy --prod --legacy --config.node-linker=hoisted release/app');
cpSync(path.join(root, 'apps', 'ui', 'dist'), path.join(stage, 'ui'), { recursive: true });

// The installer names the install folder after the package (Programs\<name>), so the staged app
// gets a plain name instead of the workspace's "@fd/desktop".
const stagedPkg = path.join(stage, 'package.json');
const pkg = { ...JSON.parse(readFileSync(stagedPkg, 'utf8')), name: 'flightdirector' };
writeFileSync(stagedPkg, `${JSON.stringify(pkg, null, 2)}\n`);

// The app's licence and the licences of what it ships with go in the install folder.
cpSync(path.join(root, 'LICENSE.md'), path.join(stage, 'LICENSE.md'));
writeNotices(path.join(stage, 'THIRD-PARTY-NOTICES.txt'));

for (const required of [
  'LICENSE.md',
  'THIRD-PARTY-NOTICES.txt',
  'dist/main.js',
  'dist/preload.cjs',
  'ui/index.html',
  'assets/icon.ico',
  'node_modules/node-pty',
  'node_modules/@fd/daemon/dist/main.js',
  'node_modules/@fd/daemon/dist/watch-worker.js',
  'node_modules/@fd/daemon/dist/program-worker.js',
  'node_modules/@fd/daemon/dist/load-worker.js',
]) {
  if (!existsSync(path.join(stage, required))) {
    console.error(`staging is missing ${required}`);
    process.exit(1);
  }
}

// x64 on any host: electron-builder.json ships only node-pty's win32-x64 files, so a build for the
// host's architecture on ARM64 Windows would have none it can load (#628).
run(
  `pnpm exec electron-builder --win nsis --x64 --projectDir release/app --config ${JSON.stringify(path.join(root, 'scripts', 'electron-builder.json'))}`,
);

// electron-builder.json leaves out node-pty's other platforms, symbols, and sources. What node-pty
// loads on win32-x64 must still be in the build.
const unpacked = path.join(out, 'win-unpacked', 'resources', 'app', 'node_modules');
for (const required of [
  ...NODE_PTY_WIN32_FILES.map((f) => path.join('node-pty', f)),
  ...KOFFI_WIN32_FILES,
]) {
  if (!existsSync(path.join(unpacked, required))) {
    console.error(`the build is missing ${required}`);
    process.exit(1);
  }
}

// Every file is no proof that it loads: koffi reads more of its own.
run(
  `node -e "require(process.argv[1]).load('kernel32.dll')" ${JSON.stringify(path.join(unpacked, 'koffi'))}`,
);

// No other program may open a debugger on it.
run(
  `node scripts/debugger-check.mjs ${JSON.stringify(path.join(out, 'win-unpacked', 'FlightDirector.exe'))}`,
);

const file = `FlightDirector Setup ${pkg.version}.exe`;
const installer = path.join(out, file);

const manifest = updateManifest(pkg.version, file, readFileSync(installer));
const tmp = path.join(out, 'update.json.tmp');
writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
renameSync(tmp, path.join(out, 'update.json'));

console.log(`\nInstaller: ${installer}`);
console.log(`Update:    ${path.join(out, 'update.json')}`);
console.log(
  `Attach both to the v${pkg.version} GitHub release; the installed app updates from there.`,
);
