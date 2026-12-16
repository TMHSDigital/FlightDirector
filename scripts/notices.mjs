// Third-party notices for the installer: the licence of every production dependency, from
// `pnpm -r licenses list --prod --json`, with each package's own licence file where it has one.
// Electron's and Chromium's licences are added by electron-builder (LICENSE.electron.txt,
// LICENSES.chromium.html). Run by scripts/package.mjs; `node scripts/notices.mjs <out>` writes it alone.
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Licences FlightDirector may ship. Anything else stops the build, to be looked at first. */
const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD']);

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/**
 * Whether a licence expression (SPDX) lets FlightDirector ship the package: `A OR B` when either
 * is allowed, `A AND B` only when both are, with parentheses (#481). Anything it cannot read,
 * such as an unbalanced parenthesis or a WITH exception, is not allowed: it is looked at first.
 */
export function allowed(expr) {
  if (typeof expr !== 'string') return false;
  const tokens = expr.match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  // or := and ('OR' and)* ; and := term ('AND' term)* ; term := id | '(' or ')'
  const term = () => {
    const t = tokens[at++];
    if (t === '(') {
      const inner = or();
      if (inner === null || tokens[at++] !== ')') return null;
      return inner;
    }
    if (t === undefined || t === ')' || t === 'AND' || t === 'OR' || t === 'WITH') return null;
    return ALLOWED.has(t);
  };
  const and = () => {
    let ok = term();
    while (ok !== null && tokens[at] === 'AND') {
      at++;
      const next = term();
      ok = next === null ? null : ok && next;
    }
    return ok;
  };
  const or = () => {
    let ok = and();
    while (ok !== null && tokens[at] === 'OR') {
      at++;
      const next = and();
      ok = next === null ? null : ok || next;
    }
    return ok;
  };
  const result = or();
  return result === true && at === tokens.length;
}

/**
 * A package with no licence file whose code is another's, by name: its notice is that one's
 * licence file, which names the real holders (#600).
 */
const SIBLING_LICENCE = { '@xterm/headless': '@xterm/xterm' };

/**
 * What ships inside a package without being a package of its own, with its own notice (#600,
 * #626): node-pty's Windows Terminal binaries and Monaco's codicon font.
 */
export const BUNDLED = `Windows Terminal: conpty.dll and OpenConsole.exe (shipped in node-pty's prebuilds)
Licence: MIT
Copyright (c) Microsoft Corporation. All rights reserved.

${MIT}

The third-party code Windows Terminal itself includes is listed in https://github.com/microsoft/terminal/blob/main/NOTICE.md.

${'='.repeat(72)}

Codicons: codicon.ttf (shipped with Monaco Editor)
Licence: CC-BY-4.0 (the font and icons), MIT (the code)
Copyright (c) Microsoft Corporation. From https://github.com/microsoft/vscode-codicons, under the Creative Commons Attribution 4.0 International licence, https://creativecommons.org/licenses/by/4.0/.`;

function licenceText(dir, pkg, dirs = new Map()) {
  // Monaco keeps the notices of the code it vendors in ThirdPartyNotices.txt (#600).
  const files = readdirSync(dir).filter((n) =>
    /^(licen[cs]e|copying|notice|third.?party.?notices)/i.test(n),
  );
  if (files.length > 0) {
    return files.map((f) => readFileSync(path.join(dir, f), 'utf8').trim()).join('\n\n');
  }
  const sibling = dirs.get(SIBLING_LICENCE[pkg.name]);
  if (sibling) return licenceText(sibling, { ...pkg, name: SIBLING_LICENCE[pkg.name] });
  const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const author = typeof meta.author === 'string' ? meta.author : meta.author?.name;
  const holder = author ?? `the authors of ${pkg.name}`;
  // The package carries no licence file: for MIT, its standard text with the holder named.
  if (pkg.license === 'MIT') return `Copyright (c) ${holder}\n\n${MIT}`;
  return `${pkg.license} licence, copyright ${holder}. The package carries no licence file; its terms are at ${pkg.homepage ?? 'its repository'}.`;
}

/** Every production dependency, from pnpm, without FlightDirector's own packages, by name. */
export function prodPackages() {
  // pnpm is a .cmd shim on Windows, so it needs a shell. The command is a fixed literal.
  const json = execSync('pnpm -r licenses list --prod --json', {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return Object.values(JSON.parse(json))
    .flat()
    .filter((p) => !p.name.startsWith('@fd/'))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function writeNotices(out) {
  const packages = prodPackages();

  const refused = packages.filter((p) => !allowed(p.license));
  if (refused.length > 0) {
    throw new Error(
      `dependencies under a licence not yet reviewed: ${refused.map((p) => `${p.name} (${p.license})`).join(', ')}`,
    );
  }

  const dirs = new Map(packages.map((p) => [p.name, p.paths[0]]));
  const parts = [
    ...packages.map(
      (p) =>
        `${p.name} ${p.versions.join(', ')}\nLicence: ${p.license}\n\n${licenceText(p.paths[0], p, dirs)}`,
    ),
    BUNDLED,
  ];
  const header =
    'FlightDirector includes the following third-party software. Each is used under its own licence, shown below. FlightDirector itself is under the PolyForm Strict License 1.0.0 (LICENSE.md).';
  writeFileSync(out, `${header}\n\n${parts.join(`\n\n${'='.repeat(72)}\n\n`)}\n`);
  return packages.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] ?? 'THIRD-PARTY-NOTICES.txt');
  console.log(`${writeNotices(out)} packages -> ${out}`);
}
