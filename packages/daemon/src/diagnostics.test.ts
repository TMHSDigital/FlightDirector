import { Diagnostics, type FlightInfo, type MissionInfo } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  daemonDiagnostics,
  diagnosticsReport,
  ErrorLog,
  featuresLine,
  type PrivateDetails,
  parseToolVersion,
  privateDetails,
  redact,
  scrubSecrets,
  signInLine,
  slowHooksLine,
} from './diagnostics.js';

const DAEMON_TOKEN = '9f3c'.repeat(16);
const HOOK_TOKEN = 'b7e1'.repeat(16);
const ID = '11111111-1111-4111-8111-111111111111';

const flight = (id: string, over: Partial<FlightInfo> = {}): FlightInfo => ({
  id,
  cwd: String.raw`C:\Users\Jane Doe\work\shop`,
  args: [],
  pid: 1,
  exit: null,
  status: 'idle',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: null,
  color: '#4e94ce',
  worktree: null,
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  ...over,
});

const mission = (over: Partial<MissionInfo> = {}): MissionInfo => ({
  id: ID,
  name: 'Refund Flow',
  goal: 'Add refunds to the checkout',
  repo: String.raw`D:\Client Work\acme-billing`,
  base: 'release/2026',
  directorId: 'd1',
  cap: 4,
  phase: 'working',
  plan: {
    summary: '',
    members: [
      { name: 'ledger', task: 't', owns: [] },
      { name: 'webhooks', task: 't', owns: [] },
    ],
  },
  approved: true,
  started: [{ name: 'ledger', flightId: 'a1' }],
  owners: [],
  permissions: [],
  createdAt: 0,
  landedAt: null,
  ...over,
});

const FLIGHTS = [
  flight('f1', { name: 'payments-api' }),
  flight('f2', {
    cwd: String.raw`C:\Users\Jane Doe\trees\shop-hotfix`,
    worktree: {
      repo: String.raw`C:\Users\Jane Doe\work\shop`,
      path: String.raw`C:\Users\Jane Doe\trees\shop-hotfix`,
      branch: 'hotfix/card-decline',
      base: 'develop',
    },
  }),
  flight('a1', { name: 'ledger', constellation: { id: ID, name: 'Refund Flow' } }),
];

const DETAILS: PrivateDetails = privateDetails({
  tokens: [DAEMON_TOKEN, HOOK_TOKEN],
  flights: FLIGHTS,
  missions: [mission()],
  user: 'Jane Doe',
  home: String.raw`C:\Users\Jane Doe`,
  host: 'JANES-LAPTOP',
  appDir: String.raw`C:\Users\Jane Doe\AppData\Local\Programs\FlightDirector\resources\app\node_modules\@fd\daemon`,
});

/** Everything in the fixtures that must not be in a report, whatever its case. */
const PRIVATE = [
  'Jane',
  'Doe',
  'JANES-LAPTOP',
  'shop',
  'acme',
  'billing',
  'Client Work',
  'hotfix',
  'card-decline',
  'develop',
  'release/2026',
  'payments-api',
  'ledger',
  'webhooks',
  'Refund',
  'refund-flow',
  'AppData',
  'Users',
  DAEMON_TOKEN,
  HOOK_TOKEN,
];

const clean = (text: string) => redact(text, DETAILS);
const leaks = (text: string) => PRIVATE.filter((p) => text.toLowerCase().includes(p.toLowerCase()));

describe('redact: paths', () => {
  it.each([
    ['a drive path', String.raw`C:\Users\Jane Doe\work\shop\src\index.ts`],
    ['a folder with spaces', String.raw`D:\Client Work\acme-billing\My Notes\to do.md`],
    ['forward slashes', 'C:/Users/Jane Doe/work/shop/src/index.ts'],
    ['a lower-case drive', String.raw`c:\users\jane doe\work\shop`],
    ['as JSON writes it', String.raw`C:\\Users\\Jane Doe\\work\\shop\\package.json`],
    ['a share', String.raw`\\JANES-LAPTOP\Users\Jane Doe\work\shop`],
    ['a share with forward slashes', '//JANES-LAPTOP/Users/Jane Doe/work/shop'],
    ['a Git Bash path', '/c/Users/Jane Doe/work/shop/.git/index.lock'],
    ['a WSL path', '/mnt/c/Users/Jane Doe/work/shop'],
    ['a POSIX home', '/home/jane/work/shop/src'],
    ['a macOS home', '/Users/jane/work/shop'],
    ['the home folder as ~', String.raw`~\work\shop\notes.txt`],
    ['the home folder as ~/', '~/work/shop/notes.txt'],
    ['an environment variable', String.raw`%USERPROFILE%\work\shop`],
    ['a file URL', 'file:///C:/Users/Jane%20Doe/work/shop/src/index.js'],
    ['a POSIX file URL', 'file:///home/jane/work/shop/index.js'],
    ['a short name', String.raw`C:\Users\JANEDO~1\work\shop`],
    ['an apostrophe in a folder', String.raw`C:\Users\Jane Doe\Jane's shop\a.txt`],
    ['brackets and commas in a folder', String.raw`D:\Client Work\acme (billing), v2\x.ts`],
  ])('removes %s', (_what, p) => {
    for (const text of [p, `open '${p}'`, `"${p}"`, `could not read ${p}`, `(${p})`, `at ${p}.`]) {
      const out = clean(text);
      expect(leaks(out), out).toEqual([]);
      expect(out).toContain('<path>');
    }
  });

  it('keeps what stands before a path, and the quotes around it', () => {
    expect(
      clean(
        String.raw`ENOENT: no such file or directory, open 'C:\Users\Jane Doe\work\shop\a.json'`,
      ),
    ).toBe("ENOENT: no such file or directory, open '<path>'");
    expect(clean(String.raw`{"cwd":"C:\\Users\\Jane Doe\\work\\shop","pid":4}`)).toBe(
      '{"cwd":"<path>","pid":4}',
    );
  });

  it('removes every path on a line', () => {
    const out = clean(
      String.raw`EPERM: operation not permitted, rename 'C:\Users\Jane Doe\a.tmp' -> 'D:\Client Work\acme-billing\a.json'`,
    );
    expect(out).toBe("EPERM: operation not permitted, rename '<path>' -> '<path>'");
    const two = clean(
      String.raw`copied C:\Users\Jane Doe\work\shop to D:\Client Work\acme-billing`,
    );
    expect(leaks(two), two).toEqual([]);
    expect(two.match(/<path>/g)).toHaveLength(2);
  });

  it('keeps the line and column after a path in a stack', () => {
    const out = clean(
      [
        'TypeError: boom',
        String.raw`    at run (C:\Users\Jane Doe\work\shop\node_modules\x\index.js:12:34)`,
        '    at file:///C:/Users/Jane%20Doe/work/shop/tool.mjs:5:6',
      ].join('\n'),
    );
    expect(out).toBe('TypeError: boom\n    at run (<path>:12:34)\n    at <path>:5:6');
  });

  it("shows the daemon's own files as <app> with the file kept", () => {
    const app = String.raw`C:\Users\Jane Doe\AppData\Local\Programs\FlightDirector\resources\app\node_modules\@fd\daemon`;
    expect(clean(String.raw`    at handleHttp (${app}\dist\server.js:512:9)`)).toBe(
      String.raw`    at handleHttp (<app>\dist\server.js:512:9)`,
    );
    expect(
      clean(
        '    at file:///C:/Users/Jane%20Doe/AppData/Local/Programs/FlightDirector/resources/app/node_modules/@fd/daemon/dist/server.js:512:9',
      ),
    ).toBe('    at <app>/dist/server.js:512:9');
    const lower = clean(`${app.toLowerCase().replaceAll('\\', '/')}/dist/main.js`);
    expect(lower).toBe('<app>/dist/main.js');
  });

  it('leaves text that only looks a little like a path', () => {
    for (const text of [
      'lint/format and git/gh queries',
      'took 3/4 of the time: 12:30',
      'saving flights.json failed',
      'either/or',
      'ratio a:b',
    ]) {
      expect(clean(text)).toBe(text);
    }
  });
});

describe('redact: names', () => {
  it.each([
    ['the user', 'signed in as Jane Doe', 'signed in as <user>'],
    ['the computer', 'host JANES-LAPTOP refused', 'host <host> refused'],
    ['a repo', 'not a git repository: shop', 'not a git repository: <repo>'],
    ['a mission repo', 'acme-billing has no commits', '<repo> has no commits'],
    ['a worktree folder', 'worktree shop-hotfix is locked', 'worktree <repo> is locked'],
    ['a flight', 'flight payments-api exited', 'flight <flight> exited'],
    [
      'a plan member not started',
      'member webhooks is not in the plan',
      'member <flight> is not in the plan',
    ],
    ['a mission', 'mission Refund Flow has no plan', 'mission <mission> has no plan'],
    ['a worktree branch', 'hotfix/card-decline is checked out', '<branch> is checked out'],
    ['a worktree base', 'cannot merge into develop', 'cannot merge into <branch>'],
    ['a mission base', 'release/2026 moved', '<branch> moved'],
    ['a landing branch', 'constellation/refund-flow/landing is behind', '<branch> is behind'],
    ['a member branch', 'constellation/refund-flow/ledger diverged', '<branch> diverged'],
    ['another case', 'PAYMENTS-API and Shop', '<flight> and <repo>'],
  ])('replaces %s', (_what, text, expected) => {
    expect(clean(text)).toBe(expected);
  });

  it('finds a name with the Turkish İ as it is written, in any case (#597)', () => {
    const details: PrivateDetails = {
      tokens: [],
      names: { user: ['İlker'], host: ['İLKER-PC'], flight: ['İzmir API'], repo: ['İstanbul'] },
    };
    expect(
      redact('flight İzmir API exited for İlker on İLKER-PC; repo İstanbul; ilker', details),
    ).toBe('flight <flight> exited for <user> on <host>; repo <repo>; <user>');
    // Others as before.
    const jurgen: PrivateDetails = { tokens: [], names: { user: ['Jürgen'] } };
    expect(redact('Jürgen JÜRGEN jürgen', jurgen)).toBe('<user> <user> <user>');
  });

  it('leaves a name that is part of a longer word, and names of one character', () => {
    const details: PrivateDetails = { tokens: [], names: { repo: ['shop', 'a'], flight: ['x'] } };
    expect(redact('a workshop for x, not shop', details)).toBe('a workshop for x, not <repo>');
  });

  it('does not touch its own placeholders when a name is the same word', () => {
    const details: PrivateDetails = {
      tokens: [],
      names: { flight: ['path', 'token'], repo: ['app'], branch: ['branch', 'flight'] },
    };
    const out = redact(
      String.raw`token ${'a1'.repeat(20)}, branch 'main', flight, app, path C:\x\y`,
      details,
    );
    expect(out).toBe("<flight> <token>, <branch> '<name>', <branch>, <repo>, <flight> <path>");
  });

  it('removes names it was not told of where git gives them away', () => {
    expect(clean("fatal: a branch named 'secret/plan' already exists")).toBe(
      "fatal: a branch named '<name>' already exists",
    );
    expect(clean("error: branch 'secret/plan' not found")).toBe("error: branch '<name>' not found");
    expect(clean('cannot lock ref refs/heads/secret/plan here')).toBe('cannot lock ref <ref> here');
    expect(clean("fatal: unable to access 'https://github.com/acme/secret-repo.git/': 403")).toBe(
      "fatal: unable to access '<url>': 403",
    );
    expect(clean('remote: git@github.com:acme/secret-repo.git rejected')).toBe(
      'remote: <url> rejected',
    );
    expect(clean('Author: Jane <jane.doe+work@example.co.uk>')).toBe('Author: Jane <<email>>');
  });
});

describe('redact: tokens', () => {
  const b64 = 'Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A=';
  const jwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkphbmUifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  it.each([
    ["the daemon's token", `token was ${DAEMON_TOKEN}`],
    ["a flight's hook token", `FD_TOKEN=${HOOK_TOKEN}`],
    ['a token in a URL', `ws://127.0.0.1:5123/ws?token=${DAEMON_TOKEN}`],
    ['a bearer header', 'Authorization: Bearer abc.def-ghi_123'],
    ['a short bearer value', 'authorization: bearer hunter2'],
    ['a GitHub token', 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'],
    ['a GitHub fine-grained token', 'github_pat_11ABCDEFG0abcdefghij_KLMNOPqrstuvwxyz0123456789'],
    ['a GitHub app token', 'ghs_A1b2C3d4E5f6G7h8I9j0'],
    ['an sk- key', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'],
    ['a short sk- key', 'sk-abcdefgh12'],
    ['a long hex string', 'a3f5c9e17b2d4f60a3f5c9e17b2d4f60a3f5c9e1'],
    ['upper-case hex', 'A3F5C9E17B2D4F60'],
    ['base64', b64],
    ['base64 with slashes and plus', 'kJ8/sL2+Qw9xZ7/aB3cD4eF5gH6iJ7kL8mN9oP0q'],
    ['base64 with no digit in it', 'QwErTyUiOpAsDfGhJkLzXcVbNmQwErTy'],
    ['a JWT', jwt],
    ['a uuid', '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b'],
    ['a named secret', 'password=hunter2'],
    ['a named secret in JSON', '{"api_key": "hunter2"}'],
  ])('removes %s', (_what, secret) => {
    for (const text of [secret, `failed: ${secret}`, `'${secret}'`, `x (${secret}), y`]) {
      const out = clean(text);
      for (const part of secret.split(/[\s"{}:=?]+/).filter((p) => p.length >= 7)) {
        if (/^(Authorization|password|api_key|FD_TOKEN|127\.0\.0\.1)$/i.test(part)) continue;
        expect(out, out).not.toContain(part);
      }
      expect(out).toMatch(/<token>|<id>|<url>/);
    }
  });

  // Each command as a flight might run it, and the secret it must lose (#562).
  const commands: [string, string][] = [
    ['export DB_PASSWORD=correcthorse', 'correcthorse'],
    ['PGPASSWORD=hunter2 psql -h db -U app', 'hunter2'],
    ['MYSQL_PWD=hunter2 mysql app', 'hunter2'],
    ['mysql -u root -phunter2 app', 'hunter2'],
    ['psql --password hunter2', 'hunter2'],
    ['gh auth login --token "abcdef123"', 'abcdef123'],
    ['curl -u admin:hunter2 https://example.test/api', 'hunter2'],
    ['curl -H "Authorization: Basic YWRtaW46aHVudGVyMg==" https://example.test', 'YWRtaW46'],
    ['export AWS_SECRET_ACCESS_KEY=abcdefghijklmnopqrstuvwxyzABCDEFGH', 'abcdefghijklmnop'],
    ['$env:GITHUB_TOKEN = "notrandomlookingvalue"', 'notrandomlookingvalue'],
    ['npm config set //registry.npmjs.org/:_authToken=abcdefabcdef', 'abcdefabcdef'],
  ];

  it.each(commands)('takes the secret out of %s, in both (#562)', (command, secret) => {
    expect(scrubSecrets(command)).not.toContain(secret);
    expect(scrubSecrets(command)).toContain('<token>');
    expect(clean(command)).not.toContain(secret);
  });

  it('keeps what only looks like a secret name (#562)', () => {
    for (const text of [
      'docker login --password-stdin',
      'docker run -v $PWD:/app node',
      'max_tokens: 4096',
      'AWS_ACCESS_KEY_ID=AKIAEXAMPLE',
      'git show 85f5f75a1c9e8b2d4f60a3f5c9e17b2d4f60a3f5',
      'mysql -u root -p app',
      'C:\\Repos\\api\\token-store\\README.md',
    ]) {
      expect(scrubSecrets(text)).toBe(text);
    }
  });

  it('keeps paths and dated file names, and still takes out tokens (#679)', () => {
    for (const text of [
      'docs/superpowers/specs/2026-12-20-phase2a-millbrook-web-design.md',
      'E:\\Spackle\\.claude-reports\\ui\\2026-12-20-pages-redesign.html',
      '.private/phase2a-millbrook-catalogue.md',
      'src/components/CartDrawerEmptyState.tsx',
    ]) {
      expect(scrubSecrets(text)).toBe(text);
    }
    for (const token of [
      'aB3dX9-Ef9hQ2Kl_Kl2mZ7No5p-No5pRt8Qr8s',
      'Xk3f9QpLm2Z8aBYt7wE0r1sDvNhQ',
      'eyJhbGciOiJIUzI1NiJ9/eyJzdWIiOiIxMjM0NTY3ODkwIn0',
    ]) {
      expect(scrubSecrets(`key ${token} here`)).toBe('key <token> here');
    }
  });

  it('keeps paths with a random folder, names from code, and ids (#725)', () => {
    const id = '0b1c2d3e-1111-4222-8333-a1b2c3d4e5f6';
    for (const text of [
      'cat "C:/Users/me/AppData/Local/Temp/claude/0123456789abcdef/tasks/bh9ajni2h.output"',
      'PhysicsRayQueryParameters3D.create(a, b)',
      'Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor',
      `Leave 1 flight: ${id}`,
      `cat /c/Users/me/.claude/projects/web-app/${id}/subagents/agent.jsonl`,
      'gh api /repos/acme/web/actions/runs/12345678901/jobs',
      'NavigationRegionBakeSettings2D=1',
    ]) {
      expect(scrubSecrets(text)).toBe(text);
    }
    // A piece that looks random goes by itself, and the rest of the path stays.
    const key = 'Xk3f9QpLm2Z8aBYt7wE0r1sDvNhQ';
    expect(scrubSecrets(`cat /home/me/projects/keys/${key}/notes`)).toBe(
      'cat /home/me/projects/keys/<token>/notes',
    );
    expect(scrubSecrets(`curl https://hooks.example.com/services/T0AB12CD3/B0AB12CD3/${key}`)).toBe(
      // Too few plain words beside it to be sure of a path: all of it goes.
      'curl https://hooks.example.<token>',
    );
  });

  it('still takes out secrets that hold slashes, or sit where a path or an id could (#725)', () => {
    const slashed = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYzEXAMPLEKEY';
    expect(scrubSecrets(`use ${slashed} now`)).toBe('use <token> now');
    expect(scrubSecrets(`x /home/me/projects/web/keys/${slashed}`)).toBe(
      'x /home/me/projects/web/keys/<token>',
    );
    expect(scrubSecrets('API_TOKEN=0b1c2d3e-1111-4222-8333-a1b2c3d4e5f6')).toBe(
      'API_TOKEN=<token>',
    );
    expect(scrubSecrets(`https://me:hunter2@example.com/services/web/app`)).not.toContain(
      'hunter2',
    );
    expect(scrubSecrets(`/srv/web/app/${'9f3c'.repeat(16)}/log`)).toBe('/srv/web/app/<token>/log');
  });

  it('takes out random tokens of every usual alphabet (#725)', () => {
    // The same tokens on every run.
    let seed = 725;
    const next = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const lower = 'abcdefghijklmnopqrstuvwxyz';
    const base62 = `${lower}${lower.toUpperCase()}0123456789`;
    const base32 = `${lower.toUpperCase()}234567`;
    for (const chars of [`${base62}+/`, `${base62}-_`, base62, `${lower}0123456789`, base32]) {
      let kept = 0;
      const count = 5000;
      for (let i = 0; i < count; i++) {
        const length = 32 + next(33);
        const token = Array.from({ length }, () => chars[next(chars.length)]).join('');
        if (scrubSecrets(`key ${token} here`) !== 'key <token> here') kept++;
      }
      // Letters alone, by chance, were never told from words.
      expect(kept / count, chars).toBeLessThan(0.005);
    }
  });

  it('removes a known token however short the text around it', () => {
    expect(clean(`x${DAEMON_TOKEN}y`)).toBe('x<token>y');
    expect(redact('key zzzzzzzz9 here', { tokens: ['zzzzzzzz9'], names: {} })).toBe(
      'key <token> here',
    );
  });

  it('leaves long words, error codes, and versions', () => {
    for (const text of [
      'ERR_STREAM_WRITE_AFTER_END',
      'ERR_INVALID_RETURN_PROPERTY_VALUE',
      '--untracked-files=all --no-optional-locks',
      'git version 2.47.1.windows.1',
      'packages/daemon/dist/server-routes',
      'abc1234 is a short commit',
      'UnhandledPromiseRejection',
    ]) {
      expect(clean(text)).toBe(text);
    }
  });
});

describe('redact: inside an error message', () => {
  it('cleans a git failure with a path, a branch, a remote, and a name', () => {
    const out = clean(
      [
        "daemon: could not add the worktree: GitError: fatal: 'hotfix/card-decline' is already checked out at 'C:/Users/Jane Doe/trees/shop-hotfix'",
        "hint: fetch from 'https://ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8@github.com/acme/shop.git'",
        '    at ChildProcess.exithandler (node:child_process:422:12)',
        String.raw`    at makeGitRunner (C:\Users\Jane Doe\AppData\Local\Programs\FlightDirector\resources\app\node_modules\@fd\daemon\dist\git.js:60:18)`,
      ].join('\n'),
    );
    expect(leaks(out), out).toEqual([]);
    expect(out).toBe(
      [
        "daemon: could not add the worktree: GitError: fatal: '<branch>' is already checked out at '<path>'",
        "hint: fetch from '<url>'",
        '    at ChildProcess.exithandler (node:child_process:422:12)',
        String.raw`    at makeGitRunner (<app>\dist\git.js:60:18)`,
      ].join('\n'),
    );
  });

  it('cleans a hook failure that carries a token and a flight', () => {
    const out = clean(
      `daemon: hook for payments-api (${ID}) refused: POST http://127.0.0.1:51234/hooks/${ID} with Authorization: Bearer ${HOOK_TOKEN} in /c/Users/Jane Doe/work/shop`,
    );
    expect(leaks(out), out).toEqual([]);
    expect(out).toBe(
      'daemon: hook for <flight> (<id>) refused: POST <url> with Authorization: Bearer <token> in <path>',
    );
  });

  it('cleans a JSON store error', () => {
    const out = clean(
      String.raw`daemon: saving flights.json failed: Error: EBUSY: resource busy or locked, open 'C:\Users\Jane Doe\AppData\Roaming\FlightDirector\flights.json' {"name":"payments-api","cwd":"C:\\Users\\Jane Doe\\work\\shop","hookToken":"${HOOK_TOKEN}"}`,
    );
    expect(leaks(out), out).toEqual([]);
    expect(out).toContain('daemon: saving flights.json failed: Error: EBUSY');
  });
});

describe('redact: phones (#476)', () => {
  it('removes tailnet logins that are not email addresses, and phone names in daemon.log', () => {
    expect(clean('refused alice@github on /flights')).toBe('refused <login> on /flights');
    expect(clean('from tag:phone-1, not paired')).toBe('from <login>, not paired');
    expect(clean(String.raw`phone "Jo's \"work\" iPhone": paired, as jo@github`)).toBe(
      'phone "<phone>": paired, as <login>',
    );
    // Versions with an @ are not logins.
    expect(clean('react@19 and node@22')).toBe('react@19 and node@22');
  });

  it('removes the paired phones by name and login wherever they stand', () => {
    const d = privateDetails({
      tokens: [],
      flights: [],
      missions: [],
      user: 'Jane',
      home: 'C:/Users/Jane',
      host: 'pc',
      phones: [{ name: 'Pixel of Jo', login: 'jo@github' }],
    });
    expect(redact('Pixel of Jo asked as jo@github', d)).toBe('<phone> asked as <login>');
  });
});

describe('privateDetails', () => {
  it('gathers the names of flights, missions, repos, and branches', () => {
    expect(DETAILS.tokens).toEqual([DAEMON_TOKEN, HOOK_TOKEN]);
    expect(DETAILS.names.user).toEqual(['Jane Doe', 'Jane Doe']);
    expect(DETAILS.names.host).toEqual(['JANES-LAPTOP']);
    expect(new Set(DETAILS.names.flight)).toEqual(new Set(['payments-api', 'ledger', 'webhooks']));
    expect(new Set(DETAILS.names.mission)).toEqual(new Set(['Refund Flow']));
    expect(new Set(DETAILS.names.repo)).toEqual(new Set(['shop', 'shop-hotfix', 'acme-billing']));
    expect(new Set(DETAILS.names.branch)).toEqual(
      new Set([
        'hotfix/card-decline',
        'develop',
        'release/2026',
        'constellation/refund-flow/landing',
        'constellation/refund-flow/ledger',
        'constellation/refund-flow/webhooks',
      ]),
    );
  });

  it('takes the user from the home folder too, written with either slash', () => {
    const d = privateDetails({
      tokens: [],
      flights: [flight('f', { cwd: 'D:/code/secret-api/' })],
      missions: [],
      user: 'jd',
      home: 'C:/Users/jane.doe',
      host: 'pc',
    });
    expect(d.names.user).toEqual(['jd', 'jane.doe']);
    expect(d.names.repo).toEqual(['secret-api']);
  });
});

describe('ErrorLog', () => {
  it('keeps the newest ten, each cut to its first lines', () => {
    let now = 0;
    const log = new ErrorLog(() => ++now);
    for (let i = 1; i <= 12; i++) log.add(`error ${i}`);
    expect(log.list().map((e) => e.text)).toEqual(
      Array.from({ length: 10 }, (_, i) => `error ${i + 3}`),
    );
    expect(log.list()[0]?.at).toBe(3);

    log.add(Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\r\n'));
    expect(log.list().at(-1)?.text).toBe('line 0\nline 1\nline 2\nline 3\nline 4\nline 5');
    log.add('x'.repeat(5000));
    expect(log.list().at(-1)?.text).toHaveLength(1000);
  });

  it('keeps what console.error and console.warn print, and still prints it', () => {
    const error = vi.fn();
    const warn = vi.fn();
    const target = { error, warn };
    const log = new ErrorLog(() => 5);
    log.capture(target);
    const err = new Error('disk full');
    target.error('daemon: saving %s failed:', 'flights.json', err);
    target.warn('daemon: slow');
    expect(error).toHaveBeenCalledExactlyOnceWith('daemon: saving %s failed:', 'flights.json', err);
    expect(warn).toHaveBeenCalledExactlyOnceWith('daemon: slow');
    const [first, second] = log.list();
    expect(first?.text).toMatch(/^daemon: saving flights\.json failed: Error: disk full\n\s+at /);
    expect(second).toEqual({ at: 5, text: 'daemon: slow', level: 'warn' });
    expect(first?.level).toBe('error');
  });

  it('counts the errors since the start, not warnings, until the user has seen them (#524)', () => {
    const log = new ErrorLog(() => 0);
    let changes = 0;
    log.onChange(() => changes++);
    for (let i = 0; i < 12; i++) log.add(`error ${i}`);
    log.add('slow', 'warn');
    // Counted past the ten it keeps.
    expect([log.unseen(), changes]).toEqual([12, 12]);
    log.markSeen();
    log.markSeen();
    expect([log.unseen(), changes]).toEqual([0, 13]);
    log.add('again');
    expect(log.unseen()).toBe(1);
  });

  it('hands each to the detailed trace too, with its method (#466)', () => {
    const target = { error: vi.fn(), warn: vi.fn() };
    const seen: [string, string][] = [];
    new ErrorLog().capture(target, (method, text) => seen.push([method, text]));
    target.error('daemon: a %s failed', 'save');
    target.warn('daemon: slow');
    expect(seen).toEqual([
      ['error', 'daemon: a save failed'],
      ['warn', 'daemon: slow'],
    ]);
  });
});

describe('parseToolVersion', () => {
  it('reads the version git and gh print', () => {
    expect(parseToolVersion('git version 2.47.1.windows.1\n')).toBe('2.47.1.windows.1');
    expect(
      parseToolVersion('gh version 2.63.0 (2024-11-27)\nhttps://github.com/cli/cli/releases\n'),
    ).toBe('2.63.0');
    expect(parseToolVersion('command not found')).toBeNull();
    expect(parseToolVersion('')).toBeNull();
  });
});

describe('featuresLine (#523)', () => {
  it('says which features are on, as levels and counts', () => {
    const on = {
      assistant: { on: true, level: 'limited' as const, repeatMinutes: 15 },
      phone: { on: true, paired: 2 },
      logging: { level: 'debug' as const, content: false },
      worktreeFolder: true,
      launches: 3,
      goalTemplates: 2,
      quickActions: 1,
    };
    expect(featuresLine(on)).toBe(
      'Features: Assistant on (Limited), repeat every 15 min, device access on (2 paired), detailed logging debug, worktree folder chosen, 3 saved launches, 2 own goal templates, 1 own quick action',
    );
    expect(
      featuresLine({
        assistant: { on: false, level: 'full', repeatMinutes: null },
        phone: { on: false, paired: 0 },
        logging: { level: 'off', content: false },
        worktreeFolder: false,
        launches: 1,
        goalTemplates: 0,
        quickActions: 0,
      }),
    ).toBe(
      'Features: Assistant off, no repeat, device access off, detailed logging off, worktree folder default, 1 saved launch, 0 own goal templates, 0 own quick actions',
    );
  });
});

describe('diagnosticsReport', () => {
  const facts = {
    appVersion: '1.5.3',
    system: 'Windows 11 Pro 10.0.26100 x64',
    node: '22.14.0',
    preflight: { missing: ['gh' as const] },
    versions: { git: '2.47.1.windows.1', gh: null },
    flights: [
      ...FLIGHTS,
      flight('f4', { status: 'working', hooksMissing: true }),
      flight('f5', { status: 'exited', exit: { exitCode: 0 } }),
    ],
    missions: [mission(), mission({ phase: 'landed' })],
    errors: [
      {
        at: Date.UTC(2026, 11, 2, 20, 15, 1),
        text:
          String.raw`daemon: could not read the mission branches: GitError: fatal: not a git repository: 'D:\Client Work\acme-billing'` +
          '\n    at run (file:///D:/x/y.js:1:2)',
      },
      { at: Date.UTC(2026, 11, 2, 20, 16, 0), text: `daemon: hook token ${HOOK_TOKEN} for ledger` },
    ],
    uptimeMs: (2 * 60 + 5) * 60_000 + 999,
    details: DETAILS,
    signIn: {
      known: true,
      loggedIn: true,
      method: 'claude.ai',
      provider: 'firstParty',
      expiresAt: Date.UTC(2026, 11, 5, 12),
    },
    now: Date.UTC(2026, 11, 2, 12),
  };

  it('says the versions, programs, hooks, counts, and last errors, and nothing private', () => {
    const report = diagnosticsReport(facts);
    expect(leaks(report), report).toEqual([]);
    expect(report).toBe(
      [
        'FlightDirector diagnostics',
        'App: 1.5.3',
        'System: Windows 11 Pro 10.0.26100 x64, Node 22.14.0',
        'Programs: claude found, git 2.47.1.windows.1, curl found, gh not found',
        'Hooks: 4 running flights, 1 with no hook event yet',
        'Claude Code sign-in: signed in (claude.ai, firstParty), ends in 3 days',
        'Flights: 5 (working 1, idle 3, exited 1)',
        'Missions: 2 (working 1, landed 1)',
        'Daemon: running for 2 h 5 min',
        'Last daemon errors (2, oldest first):',
        "- 2026-12-02T20:15:01.000Z daemon: could not read the mission branches: GitError: fatal: not a git repository: '<path>'",
        '      at run (<path>:1:2)',
        '- 2026-12-02T20:16:00.000Z daemon: hook token <token> for <flight>',
        'Paths, names, and tokens were replaced by placeholders such as <path>.',
      ].join('\n'),
    );
  });

  it('says so when there is nothing to count, curl is missing, or the version is not one', () => {
    const report = diagnosticsReport({
      ...facts,
      appVersion: String.raw`C:\Users\Jane Doe`,
      preflight: { missing: ['claude', 'git', 'curl', 'gh'] },
      versions: { git: null, gh: null },
      flights: [flight('f1')],
      missions: [],
      errors: [],
      uptimeMs: 30_000,
      signIn: { ...facts.signIn, known: false },
    });
    expect(leaks(report), report).toEqual([]);
    expect(report.split('\n').slice(1, -1)).toEqual([
      'App: unknown version',
      'System: Windows 11 Pro 10.0.26100 x64, Node 22.14.0',
      'Programs: claude not found, git not found, curl not found, gh not found',
      'Hooks: 1 running flight, 0 with no hook event yet, SessionStart cannot arrive without curl',
      'Claude Code sign-in: not known',
      'Flights: 1 (idle 1)',
      'Missions: 0',
      'Daemon: running for 0 min',
      'Last daemon errors: none since the daemon started',
    ]);
  });
});

describe('signInLine', () => {
  const NOW = Date.UTC(2026, 11, 2, 12);
  const known = { known: true, loggedIn: true, method: null, provider: null, expiresAt: null };
  it('says whether Claude Code is signed in, how, and for how long, and nothing more', () => {
    expect(signInLine(known, NOW)).toBe('signed in');
    expect(signInLine({ ...known, method: 'claude.ai' }, NOW)).toBe('signed in (claude.ai)');
    expect(signInLine({ ...known, expiresAt: NOW - 1 }, NOW)).toBe('signed in, ended');
    expect(signInLine({ ...known, expiresAt: NOW + 5 * 3_600_000 }, NOW)).toBe(
      'signed in, ends in 5 h',
    );
    expect(signInLine({ ...known, loggedIn: false }, NOW)).toBe('not signed in');
    expect(signInLine({ ...known, known: false }, NOW)).toBe('not known');
  });
});

describe('daemonDiagnostics', () => {
  it('asks only for the versions of git and gh, and only when they were found', async () => {
    const versionOf = vi.fn(async (tool: 'git' | 'gh') => (tool === 'git' ? '2.47.1' : '2.63.0'));
    const errors = new ErrorLog(() => 0);
    errors.add(`token ${DAEMON_TOKEN} in ${FLIGHTS[0]?.cwd}`);
    const source = { appVersion: '1.5.3', errors, startedAt: 0, versionOf };
    const state = { tokens: [DAEMON_TOKEN], flights: FLIGHTS, missions: [mission()] };

    const all = await daemonDiagnostics(source, { ...state, preflight: { missing: [] } }, 60_000);
    expect(versionOf.mock.calls).toEqual([['git'], ['gh']]);
    expect(all).toContain('Programs: claude found, git 2.47.1, curl found, gh 2.63.0');
    expect(all).toContain('Daemon: running for 1 min');
    expect(all).toContain('- 1970-01-01T00:00:00.000Z token <token> in <path>');
    expect(all).not.toContain(DAEMON_TOKEN);

    versionOf.mockClear();
    versionOf.mockRejectedValueOnce(new Error('spawn git ENOENT'));
    const some = await daemonDiagnostics(source, { ...state, preflight: { missing: ['gh'] } });
    expect(versionOf.mock.calls).toEqual([['git']]);
    expect(some).toContain('Programs: claude found, git found, curl found, gh not found');
  });
});

describe('diagnostics with detailed logging on (#406)', () => {
  const base = {
    appVersion: '1.5.3',
    system: 'Windows 11 Pro 10.0.26100 x64',
    node: '22.14.0',
    preflight: { missing: [] },
    versions: { git: null, gh: null },
    flights: [],
    missions: [],
    errors: [],
    uptimeMs: 1000,
    details: DETAILS,
    now: Date.UTC(2026, 11, 2, 12),
  };

  it('adds the recent trace, with paths, names, and tokens replaced', () => {
    const report = diagnosticsReport({
      ...base,
      trace: [
        {
          t: Date.UTC(2026, 11, 2, 11, 59),
          seq: 7,
          lvl: 'info',
          proc: 'daemon',
          c: 'flights',
          e: 'status',
          id: { flightId: 'f1' },
          d: { cwd: String.raw`D:\Client Work\acme-billing`, token: HOOK_TOKEN, to: 'done' },
        },
      ],
    });
    expect(report).toContain('Recent trace (1 event):');
    expect(report).toContain('flights status');
    expect(report).toContain('"to":"done"');
    expect(report).not.toContain('acme-billing');
    expect(report).not.toContain(HOOK_TOKEN);
  });

  it('fits the protocol with a full trace, the most errors, and a long last run (#475)', () => {
    const trace = Array.from({ length: 3000 }, (_, i) => ({
      t: Date.UTC(2026, 11, 2, 11) + i,
      seq: i,
      lvl: 'info' as const,
      proc: 'daemon' as const,
      c: 'flights',
      e: `event-${i}`,
      d: { to: 'working', n: i },
    }));
    const report = diagnosticsReport({
      ...base,
      errors: Array.from({ length: 10 }, (_, i) => ({
        at: i,
        text: `error ${i} ${'x '.repeat(900)}`,
      })),
      previousRun: `at 2026-12-13T18:00:00.000Z with code 1; ${'y '.repeat(900)}`,
      trace,
    });
    expect(Diagnostics.safeParse({ report }).success).toBe(true);
    expect(report).toMatch(/Recent trace \(3000 events, the newest \d+ shown\):/);
    expect(report).toContain('event-2999');
    expect(report).not.toMatch(/event-0\b/);
    expect(report.endsWith('placeholders such as <path>.')).toBe(true);
  });

  it('says nothing of a trace when there is none', () => {
    expect(diagnosticsReport(base)).not.toContain('Recent trace');
  });

  it('says how the daemon before ended when this one was restarted, redacted (#470)', () => {
    const report = diagnosticsReport({
      ...base,
      previousRun: String.raw`at 2026-12-13T18:00:00.000Z with code 1; its last lines:
daemon: saving D:\Client Work\acme-billing\x failed
daemon exited unexpectedly (code 1)`,
    });
    expect(report).toContain(
      'Daemon restarted in this app session; the one before ended at 2026-12-13T18:00:00.000Z with code 1; its last lines:\n  daemon: saving <path>',
    );
    expect(report).toContain('\n  daemon exited unexpectedly (code 1)');
    expect(report).not.toContain('acme-billing');
    expect(diagnosticsReport(base)).not.toContain('Daemon restarted');
  });
});

describe('slowHooksLine (#522)', () => {
  it('says there were none, or how many and the slowest, with no more than event and time', () => {
    expect(slowHooksLine({ slow: 0, slowest: [] })).toBe('Slow hook answers: none past 500 ms');
    expect(
      slowHooksLine({
        slow: 3,
        slowest: [
          { event: 'PreToolUse', ms: 2400 },
          { event: 'Stop', ms: 700 },
        ],
      }),
    ).toBe('Slow hook answers: 3 past 500 ms; slowest PreToolUse 2400 ms, Stop 700 ms');
  });
});
