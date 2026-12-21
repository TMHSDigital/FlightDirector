import { describe, expect, it } from 'vitest';
import { MAX_MEMBER_CAP } from './limits.js';
import {
  AFTER_LANDING,
  braceAlternatives,
  directorBrief,
  globMatches,
  MISSION_TEMPLATES,
  memberBrief,
  memberKey,
  memberLabel,
  missionName,
  missionTemplates,
  ownedKey,
  ownerOf,
  ownsPath,
  planOwners,
  planProblem,
  sameMemberName,
} from './mission.js';
import {
  CreateMissionRequest,
  MAX_CHECK_SUMMARY,
  MissionCheck,
  MissionPlan,
  OwnedPath,
  SavedLaunch,
} from './protocol.js';
import { MAX_TEMPLATE_GOAL, Settings } from './settings.js';

describe('ownership', () => {
  it('matches files, folders, and globs, in any case and with either slash', () => {
    expect(ownsPath('src/routes/login.ts', 'src\\Routes\\Login.ts')).toBe(true);
    expect(ownsPath('src/routes', 'src/routes/login.ts')).toBe(true);
    expect(ownsPath('src/routes/', 'src/routes/deep/a.ts')).toBe(true);
    expect(ownsPath('src/route', 'src/routes/login.ts')).toBe(false);
    expect(ownsPath('src/*.ts', 'src/a.ts')).toBe(true);
    expect(ownsPath('src/*.ts', 'src/deep/a.ts')).toBe(false);
    expect(ownsPath('src/**/*.ts', 'src/a.ts')).toBe(true);
    expect(ownsPath('src/**/*.ts', 'src/deep/er/a.ts')).toBe(true);
    expect(ownsPath('web/**', 'web/form/RefundForm.tsx')).toBe(true);
    expect(ownsPath('docs/?.md', 'docs/a.md')).toBe(true);
    expect(ownsPath('a+b.ts', 'a+b.ts')).toBe(true);
    expect(ownedKey('./src//x/')).toBe('src//x');
  });

  it('matches globs as the regex it replaced did, for every short glob and path', () => {
    // The old matcher: the glob as a regex.
    const regex = (glob: string) => {
      const body = glob
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\/|\*\*|\*|\?/g, (w) =>
          w === '**/' ? '(?:.*/)?' : w === '**' ? '.*' : w === '*' ? '[^/]*' : '[^/]',
        );
      return new RegExp(`^${body}$`);
    };
    const words = (alphabet: string, max: number) => {
      let all = [''];
      let last = [''];
      for (let i = 0; i < max; i++) {
        last = last.flatMap((w) => [...alphabet].map((c) => w + c));
        all = all.concat(last);
      }
      return all;
    };
    const targets = words('ab/', 5);
    const wrong: string[] = [];
    for (const glob of words('a*?/', 5)) {
      const re = regex(glob);
      for (const target of targets) {
        if (globMatches(glob, target) !== re.test(target)) wrong.push(`${glob} on ${target}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(globMatches('a.b', 'axb')).toBe(false);
    expect(globMatches('**/[id].tsx', 'app/users/[id].tsx')).toBe(true);
  });

  it('matches a glob with many wildcards at once, where a regex backtracked for minutes', () => {
    const started = performance.now();
    expect(ownsPath(`${'*a'.repeat(120)}b`, `${'a'.repeat(1000)}c`)).toBe(false);
    expect(ownsPath(`${'**/'.repeat(80)}x.ts`, `${'a/'.repeat(400)}y.ts`)).toBe(false);
    expect(ownsPath(`${'**/'.repeat(80)}x.ts`, `${'a/'.repeat(400)}x.ts`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('reads {a,b} as alternatives, and a brace pair without a comma as text', () => {
    expect(ownsPath('src/**/*.{ts,tsx}', 'src/ui/App.tsx')).toBe(true);
    expect(ownsPath('src/**/*.{ts,tsx}', 'src/a.ts')).toBe(true);
    expect(ownsPath('src/**/*.{ts,tsx}', 'src/a.css')).toBe(false);
    expect(ownsPath('{apps,packages}/ui', 'packages/ui/src/x.ts')).toBe(true);
    expect(ownsPath('{apps,packages}/ui', 'scripts/ui/x.ts')).toBe(false);
    expect(ownsPath('a/{b,c{d,e}}.ts', 'a/ce.ts')).toBe(true);
    expect(ownsPath('a/{b,c{d,e}}.ts', 'a/c.ts')).toBe(false);
    expect(ownsPath('app/{slug}/page.tsx', 'app/{slug}/page.tsx')).toBe(true);
    expect(braceAlternatives('x.{a,b}').sort()).toEqual(['x.a', 'x.b']);
    // Bounded: groups that would pass 64 paths stay text, and matching stays quick.
    const many = '{a,b}'.repeat(50);
    const started = performance.now();
    expect(braceAlternatives(many).length).toBeLessThanOrEqual(64);
    expect(ownsPath(many, 'a'.repeat(50))).toBe(false);
    expect(performance.now() - started).toBeLessThan(2000);
    // The most specific owner is the alternative that matched, not the whole pattern's length.
    const owners = [
      { path: '{src,packages/shared/src/protocol.ts,docs}', member: 'wide' },
      { path: 'src/routes', member: 'web' },
    ];
    expect(ownerOf('src/routes/login.ts', owners)).toBe('web');
  });

  it('reads "." parts as the folder they are in, and "." alone as the whole repo', () => {
    expect(ownedKey('./src/./x')).toBe('src/x');
    expect(ownsPath('./src/x', 'src/x/a.ts')).toBe(true);
    expect(ownsPath('.\\src\\*.ts', 'src/a.ts')).toBe(true);
    expect(ownsPath('.', 'README.md')).toBe(true);
    expect(ownsPath('./', 'src/deep/a.ts')).toBe(true);
    expect(ownsPath('.env', 'README.md')).toBe(false);
    expect(ownsPath('.env', '.env')).toBe(true);
    const owners = [
      { path: '.', member: 'everything' },
      { path: 'docs', member: 'docs' },
    ];
    expect(ownerOf('docs/a.md', owners)).toBe('docs');
    expect(ownerOf('src/a.ts', owners)).toBe('everything');
  });

  it('gives a file to the most specific owner, or nobody', () => {
    const owners = [
      { path: 'src/**', member: 'api' },
      { path: 'src/routes/login.ts', member: 'web' },
      { path: 'docs', member: 'docs' },
    ];
    expect(ownerOf('src/routes/login.ts', owners)).toBe('web');
    expect(ownerOf('src/refunds.ts', owners)).toBe('api');
    expect(ownerOf('docs/refunds.md', owners)).toBe('docs');
    expect(ownerOf('README.md', owners)).toBeNull();
  });

  it('lists a plan as owners, and checks owned paths stay inside the repo', () => {
    const plan = MissionPlan.parse({
      members: [
        { name: 'api', task: 'Endpoint.', owns: ['src/api'] },
        { name: 'web', task: 'Form.', owns: ['web/**', 'src/routes/login.ts'] },
        { name: 'docs', task: 'Docs.' },
      ],
    });
    expect(planOwners(plan)).toEqual([
      { path: 'src/api', member: 'api' },
      { path: 'web/**', member: 'web' },
      { path: 'src/routes/login.ts', member: 'web' },
    ]);
    expect(OwnedPath.safeParse('C:\\x').success).toBe(false);
    expect(OwnedPath.safeParse('/etc').success).toBe(false);
    expect(OwnedPath.safeParse('src/../x').success).toBe(false);
    expect(
      MissionPlan.safeParse({
        members: [
          { name: 'A', task: 't' },
          { name: 'a', task: 't' },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('missions', () => {
  it('names a mission from the first clause of its goal, when that is short', () => {
    expect(missionName('Add refunds: the API, the form, and the docs.')).toBe('Add refunds');
    expect(missionName('Add dark mode.')).toBe('Add dark mode');
    expect(missionName('Move to v1.2 of the API\nand update the docs')).toBe(
      'Move to v1 2 of the API',
    );
    expect(missionName('!!!')).toBe('Mission');
    expect(missionName('(urgent) fix the build')).toBe('urgent fix the build');
  });

  it('falls back to the first five words of a long first clause', () => {
    expect(
      missionName('Fix the login bug where users are logged out after five minutes of use.'),
    ).toBe('Fix the login bug');
    expect(missionName(`${'x'.repeat(60)} and more`).length).toBe(48);
  });

  it('ends a CJK goal at its full-width stop, and a long one at a phrase (#616)', () => {
    expect(missionName('認証を追加する。テストも書く')).toBe('認証を追加する');
    expect(missionName('ログインの不具合を直す：セッションが切れる')).toBe(
      'ログインの不具合を直す',
    );
    const phrase = 'あ'.repeat(30);
    expect(missionName(`${phrase}、${phrase}、${phrase}`)).toBe(phrase);
    // A character outside the BMP at the cut (U+20000, two UTF-16 units) is never split in half.
    expect(missionName(`${'x'.repeat(47)}\u{20000}\u{20000}`)).toBe('x'.repeat(47));
  });

  it('keeps a word with an apostrophe whole', () => {
    expect(missionName("Work through this repo's open GitHub issues")).toBe(
      'Work through this repos open GitHub issues',
    );
    expect(missionName('Fix the user’s profile page')).toBe('Fix the users profile page');
    expect(missionName("Don't break the build - ever")).toBe('Dont break the build ever');
  });

  it('never ends a name on a one-letter word or a word like "this", "the", "a"', () => {
    expect(missionName('Work through this')).toBe('Work through');
    expect(missionName("Tidy up this repo's")).toBe('Tidy up this repos');
    expect(missionName('Tidy up this repo s')).toBe('Tidy up this repo');
    expect(missionName('Move everything over to the: new API')).toBe('Move everything over');
    // A name of one word keeps it, whatever it is.
    expect(missionName('This.')).toBe('This');
  });

  it('gives every built-in template a name that reads well', () => {
    const names = Object.fromEntries(MISSION_TEMPLATES.map((t) => [t.id, missionName(t.goal)]));
    expect(names).toEqual({
      audit: 'Audit this repo for real reproducible problems',
      issues: 'Work through this repos open GitHub issues',
      feature: 'Add this feature',
      tests: 'Raise test coverage where it matters most',
      public: 'Check this repo',
      docs: 'Bring the docs in line with the code',
      triage: 'Triage this repos open GitHub issues',
      bugs: 'Fix this repos open bug reports',
      security: 'Review this repo for security problems',
      performance: 'Find the slowest paths',
      dependencies: 'Bring this repos dependencies up to date',
      refactor: 'Refactor this part',
    });
  });

  it('validates a mission request', () => {
    expect(CreateMissionRequest.safeParse({ repo: 'D:\\shop', goal: 'Add refunds.' }).success).toBe(
      true,
    );
    expect(CreateMissionRequest.safeParse({ repo: 'D:\\shop', goal: ' ' }).success).toBe(false);
    // Claude in Chrome is for single flights, never a mission's.
    const withArgs = (args: string[]) =>
      CreateMissionRequest.safeParse({ repo: 'D:\\shop', goal: 'Add refunds.', args }).success;
    expect(withArgs(['--model', 'opus'])).toBe(true);
    expect(withArgs(['--model', 'opus', '--chrome'])).toBe(false);
    expect(CreateMissionRequest.safeParse({ repo: 'D:\\shop', goal: 'x', cap: 13 }).success).toBe(
      false,
    );
  });

  it('briefs the Director with its branch, cap, rules, and the goal last', () => {
    const brief = directorBrief({
      name: 'Refund Work',
      base: 'main',
      goal: 'Add refunds.',
      cap: 4,
      testCommand: 'pnpm test',
      instructions: 'Keep it small.',
    });
    expect(brief).toContain('constellation/refund-work/landing, cut from main');
    expect(brief).toContain('at most 4');
    expect(brief).toContain('`pnpm test`');
    expect(brief).toContain('never push');
    expect(brief).toContain('From the user: Keep it small.');
    expect(brief.trimEnd().endsWith('The goal: Add refunds.')).toBe(true);
  });

  it("frames a repo's standing instructions as the user's for this repo, only when there are some (#511)", () => {
    const plain = directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 });
    expect(plain).not.toContain('in this repo:');
    const brief = directorBrief({
      name: 'R',
      base: 'main',
      goal: 'Add refunds.',
      cap: 3,
      standing: 'Write short commits.',
      repoStanding: 'Run pnpm verify before landing.',
      instructions: 'Keep it small.',
    });
    expect(brief).toContain(
      'From the user, for every mission in this repo: Run pnpm verify before landing.',
    );
    // After the user's instructions for every mission, before this mission's own and the goal.
    const at = (text: string) => brief.indexOf(text);
    expect(at('for every mission:')).toBeLessThan(at('for every mission in this repo:'));
    expect(at('for every mission in this repo:')).toBeLessThan(at('From the user: Keep it small.'));
    expect(brief.trimEnd().endsWith('The goal: Add refunds.')).toBe(true);
  });

  it('gives the setup step to the Director and first to a member, only when there is one (#639)', () => {
    const m = { name: 'R', base: 'main', goal: 'g', cap: 3 };
    const member = { name: 'x', task: 't', owns: [] };
    expect(directorBrief(m)).not.toContain('setup step');
    expect(memberBrief(m, member)).toMatch(/^You are x/);
    expect(directorBrief({ ...m, setup: 'pnpm i' })).toContain('new worktree: pnpm i.');
    expect(memberBrief({ ...m, setup: 'pnpm i' }, member)).toMatch(
      /^Before anything else, .*: pnpm i\n\nYou are x/,
    );
  });

  it('mentions record_check only when the user asked for a recorded check (#510)', () => {
    expect(directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 })).not.toContain(
      'record_check',
    );
    const brief = directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3, requireCheck: true });
    expect(brief).toContain('The user asked for a recorded check before landing');
    expect(brief).toContain('call record_check with its commit (git rev-parse HEAD)');
    expect(brief).toContain('record it again after any new commit');
  });

  it('checks a mission request and a recorded check at the boundary (#510)', () => {
    const req = { repo: 'D:\\shop', goal: 'Add refunds.' };
    expect(CreateMissionRequest.parse({ ...req, requireCheck: true }).requireCheck).toBe(true);
    expect(CreateMissionRequest.safeParse({ ...req, requireCheck: 'yes' }).success).toBe(false);
    const sha = 'a'.repeat(40);
    expect(MissionCheck.safeParse({ commit: sha, summary: 'ok', at: 1 }).success).toBe(true);
    // Always a full sha, never a short one or a ref.
    for (const commit of ['abc1234', 'HEAD', 'A'.repeat(40), `${sha}z`]) {
      expect(MissionCheck.safeParse({ commit, summary: 'ok', at: 1 }).success).toBe(false);
    }
    expect(
      MissionCheck.safeParse({ commit: sha, summary: 'x'.repeat(MAX_CHECK_SUMMARY + 1), at: 1 })
        .success,
    ).toBe(false);
  });

  it('tells the Director how notes, full reports, and held prompts reach it', () => {
    const brief = directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 });
    expect(brief).toContain('`<member> left a note: <text>` when a member posts a note');
    expect(brief).toContain('read_notes reads them all');
    expect(brief).toContain("member_report(name) returns that member's last message in full");
    expect(brief).toContain('answers `held until <member> finishes its turn`');
  });

  it('tells the Director to say what is left after landing, and to offer to do it', () => {
    const brief = directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 });
    expect(brief).toMatch(/7\. After landing, tell the user what is left for them/);
    expect(brief).toMatch(
      /the push \(nothing is pushed\), issues to close, things to check by eye/,
    );
    expect(brief).toContain('Offer to do the ones you can');
    // What it may do after landing, in the same words as the answer of its land tool: follow-up
    // on the user's own word, a push included, in the base's checkout.
    expect(brief).toContain('start nothing on your own');
    expect(brief).toContain(AFTER_LANDING);
    expect(AFTER_LANDING).toMatch(/a push included, but only the user can ask/);
    expect(brief).toContain('on main in the folder where it is checked out, not in this worktree');
    expect(brief).toContain('never push (step 7 has the one exception)');
  });

  it('tells the Director that worktrees start with nothing installed', () => {
    const brief = directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 });
    expect(brief).toContain('a fresh checkout with nothing installed or built in it');
    expect(brief).toContain("name that command in each member's task");
  });

  it("has the Director carry the goal's rules for every member into each task", () => {
    // A member is briefed with its task alone, so what a template asks of every member
    // (reading issues, proving a change, commit messages) reaches it only this way.
    const brief = directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 });
    expect(brief).toContain('A member sees only its own task, never the goal');
    const member = memberBrief(
      { name: 'R', base: 'main', goal: 'Secret goal.', cap: 3 },
      { name: 'deps', task: 'Upgrade.', owns: ['package.json', 'pnpm-lock.yaml'] },
    );
    expect(member).not.toContain('Secret goal.');
    // The member that owns the lockfile may run the package manager that writes it.
    expect(member).toContain('a tool your task needs, such as a package manager');
  });

  it('tells the Director to ask the user with the question prompt', () => {
    const brief = directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 });
    expect(brief).toContain('ask with the AskUserQuestion tool');
    expect(brief).toContain('2 to 4 concrete options and the one you recommend first');
    expect(brief).toContain('Never end a turn with a list of questions in plain text');
    expect(brief).toContain('a question cannot approve a plan or a permission');
    // It read as a reason not to offer.
    expect(brief).not.toContain('change nothing more');
  });

  it('briefs a member with its branch, what it owns, and its task last', () => {
    const ctx = { name: 'Refund Work', base: 'main', goal: 'g', cap: 6 };
    const brief = memberBrief(ctx, { name: 'web', task: 'Build the form.', owns: ['web/**'] });
    expect(brief).toContain('constellation/refund-work/web');
    expect(brief).toContain('You own: web/**.');
    expect(brief.trimEnd().endsWith('Your task: Build the form.')).toBe(true);
    expect(memberBrief(ctx, { name: 'x', task: 't', owns: [] })).toContain(
      'You own no files outright',
    );
  });

  it('tells a member its worktree has nothing installed, even if its task does not (#227)', () => {
    const ctx = { name: 'Refund Work', base: 'main', goal: 'g', cap: 6 };
    const brief = memberBrief(ctx, { name: 'web', task: 'Build the form.', owns: [] });
    expect(brief).toContain('fresh checkout with nothing installed');
    expect(brief).toContain('install them first');
  });

  it('sends a member with a question to the Director, never the user (#516)', () => {
    const ctx = { name: 'Refund Work', base: 'main', goal: 'g', cap: 6 };
    const brief = memberBrief(ctx, { name: 'web', task: 'Build the form.', owns: [] });
    expect(brief).toContain(
      'If you have a question about your task, do not ask the user (no AskUserQuestion): post it to the Flight Director with post_note',
    );
  });
});

describe('saved missions and mission defaults', () => {
  it('saves a mission with no flights, but not an empty launch', () => {
    const mission = { repo: 'D:\\shop', goal: 'Add refunds.' };
    expect(SavedLaunch.safeParse({ name: 'Refunds', flights: [], mission }).success).toBe(true);
    // A mission's repo is an absolute folder.
    const relative = { ...mission, repo: 'shop' };
    expect(SavedLaunch.safeParse({ name: 'Refunds', flights: [], mission: relative }).success).toBe(
      false,
    );
    expect(SavedLaunch.safeParse({ name: 'Nothing', flights: [] }).success).toBe(false);
  });

  it('checks mission defaults in Settings', () => {
    expect(Settings.safeParse({ missionDefaults: { cap: 4, mode: 'auto' } }).success).toBe(true);
    // The schema's own limit is the member cap.
    expect(Settings.safeParse({ missionDefaults: { cap: MAX_MEMBER_CAP } }).success).toBe(true);
    expect(Settings.safeParse({ missionDefaults: { cap: MAX_MEMBER_CAP + 1 } }).success).toBe(
      false,
    );
    expect(Settings.safeParse({ missionDefaults: { mode: 'bypassPermissions' } }).success).toBe(
      false,
    );
  });
});

describe('planProblem', () => {
  const plan = (...names: string[]) => ({
    summary: '',
    members: names.map((name) => ({ name, task: 'Do it.', owns: [] })),
  });

  it('wants a branch and a folder of its own for every member', () => {
    expect(planProblem(plan('api', 'web', 'docs'))).toBeNull();
    expect(planProblem(plan('api v1', 'API-v1'))).toMatch(/api v1 and API-v1 would share a branch/);
    // "landing" becomes landing-member, so the two collide.
    expect(planProblem(plan('landing', 'landing-member'))).toMatch(/share a branch/);
    expect(planProblem(plan('api', ' Director '))).toMatch(/Flight Director/);
  });
});

describe('goal templates and standing instructions', () => {
  it("offers the user's own templates first, then the built-in ones not hidden", () => {
    const all = missionTemplates({});
    expect(all.map((t) => t.id)).toEqual(MISSION_TEMPLATES.map((t) => t.id));
    const mine = missionTemplates({
      missionTemplates: [{ name: 'Release prep', goal: 'Get ready to release.' }],
      hiddenMissionTemplates: ['docs', 'tests'],
    });
    expect(mine[0]).toEqual({ name: 'Release prep', goal: 'Get ready to release.' });
    expect(mine.map((t) => t.name)).toEqual([
      'Release prep',
      'Full audit',
      'Open issues',
      'New feature',
      'Before going public',
      'Triage issues',
      'Fix open bugs',
      'Security review',
      'Performance pass',
      'Dependency upgrades',
      'Refactor a module',
    ]);
    // The scan before going public covers the history and never repeats a secret.
    const scan = MISSION_TEMPLATES.find((t) => t.id === 'public')?.goal ?? '';
    expect(scan).toMatch(/whole git history/);
    expect(scan).toMatch(/Never write a secret's value/);
    expect(scan).toMatch(/Do not rewrite history, force anything, or push/);
    expect(scan.length).toBeLessThanOrEqual(8000);
    // Fixed issues are closed only once the user says so.
    const issues = MISSION_TEMPLATES.find((t) => t.id === 'issues')?.goal ?? '';
    expect(issues).toMatch(/After landing, tell me which issues are fully fixed and ask before/);
    // The form of gh issue view that also works on an older gh.
    expect(issues).toContain('gh issue view <number> --json title,body,comments');
    expect(issues).toMatch(/close each with a comment naming its commit/);
    expect(issues).toMatch(/tick the finished items of the ones that are partly done/);
    // Plain text, in the project's own style.
    for (const t of MISSION_TEMPLATES) expect(t.goal).not.toMatch(/\u2014/);
  });

  it('gives every template the same footing (#514)', () => {
    const goal = (id: string) => MISSION_TEMPLATES.find((t) => t.id === id)?.goal ?? '';
    for (const t of MISSION_TEMPLATES) {
      expect(t.goal.length, t.id).toBeLessThanOrEqual(MAX_TEMPLATE_GOAL);
      // Every one that reads GitHub issues says how, for the Director and its members alike.
      if (/gh issue/.test(t.goal)) {
        expect(t.goal, t.id).toMatch(/gh issue view <number> --json title,body,comments/);
        expect(t.goal, t.id).toMatch(/have members read them the same way/);
      }
    }
    // Every one that changes code says how each change is shown to work.
    for (const id of ['audit', 'issues', 'feature', 'tests', 'bugs', 'security', 'refactor']) {
      expect(goal(id), id).toMatch(/test/);
    }
    expect(goal('performance')).toMatch(/before and after numbers/);
    expect(goal('docs')).toMatch(/Run every command and example/);
    // The crew cannot share a file: the lockfile stays with one member.
    expect(goal('dependencies')).toMatch(/Keep every manifest and lockfile with one member/);
    expect(goal('audit')).toMatch(/lockfile with one member/);
    // A placeholder left empty is asked about, not guessed.
    for (const id of ['feature', 'refactor']) expect(goal(id), id).toMatch(/still empty, ask me/);
    // A fix of an issue closes it, and users hear of it.
    for (const id of ['issues', 'bugs']) {
      expect(goal(id), id).toMatch(/Fixes #<number>/);
      expect(goal(id), id).toMatch(/changelog/);
    }
  });

  it('keeps templates and standing instructions in Settings, within limits', () => {
    const ok = Settings.safeParse({
      missionTemplates: [{ name: ' Release prep ', goal: 'Get ready.' }],
      hiddenMissionTemplates: ['docs'],
      directorInstructions: 'Small commits.',
    });
    expect(ok.success && ok.data.missionTemplates?.[0]?.name).toBe('Release prep');
    expect(Settings.safeParse({ missionTemplates: [{ name: '', goal: 'x' }] }).success).toBe(false);
    expect(Settings.safeParse({ missionTemplates: [{ name: 'x', goal: '' }] }).success).toBe(false);
    const many = Array.from({ length: 31 }, (_, i) => ({ name: `t${i}`, goal: 'g' }));
    expect(Settings.safeParse({ missionTemplates: many }).success).toBe(false);
  });

  it("puts the standing instructions in the Director brief, before the mission's own", () => {
    const brief = directorBrief({
      name: 'Refunds',
      base: 'main',
      goal: 'Add refunds.',
      cap: 3,
      standing: 'Small commits.',
      instructions: 'Skip the docs.',
    });
    expect(brief).toContain('From the user, for every mission: Small commits.');
    expect(brief.indexOf('for every mission')).toBeLessThan(
      brief.indexOf('From the user: Skip the docs.'),
    );
    expect(directorBrief({ name: 'R', base: 'main', goal: 'g', cap: 3 })).not.toContain(
      'every mission',
    );
  });
});

describe('member names', () => {
  it('match with any case and surrounding spaces', () => {
    expect(memberKey('  API ')).toBe('api');
    expect(sameMemberName('api', ' API')).toBe(true);
    expect(sameMemberName('api', 'api-2')).toBe(false);
  });

  it('label a flight by its name, else its id', () => {
    expect(memberLabel({ id: 'f1', name: 'api' })).toBe('api');
    expect(memberLabel({ id: 'f1', name: null })).toBe('f1');
  });
});
