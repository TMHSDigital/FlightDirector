import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, HookPayload } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import type { MissionRecord } from './missions.js';
import { denyAnswer, MAX_REFUSED, RefusedEdits, refusedEdit } from './ownership.js';
import { realPathWithin } from './touched.js';

const ID = '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b';
const root = path.join('D:', 'My Work', '.flights', 'shop', 'refunds-web');

const mission: MissionRecord = {
  id: ID,
  name: 'Refunds',
  goal: 'g',
  repo: path.join('D:', 'My Work', 'shop'),
  base: 'main',
  args: [],
  cap: 6,
  plan: null,
  approved: true,
  owners: [
    { path: 'src/routes/**', member: 'api' },
    { path: 'web', member: 'web' },
  ],
  createdAt: 0,
  landedAt: null,
};

const me = (over: Partial<FlightInfo> = {}): FlightInfo => ({
  id: 'web',
  cwd: root,
  args: [],
  pid: 1,
  exit: null,
  status: 'working',
  statusSince: 0,
  sessionId: null,
  hasConversation: false,
  muted: false,
  notice: null,
  name: 'web',
  color: '#4e94ce',
  worktree: { repo: mission.repo, path: root, branch: 'constellation/refunds/web' },
  stopped: false,
  crashSeen: false,
  hooksMissing: false,
  promptPending: false,
  constellation: { id: ID, name: 'Refunds' },
  ...over,
});

const pre = (file: string, tool = 'Edit'): HookPayload => ({
  hook_event_name: 'PreToolUse',
  tool_name: tool,
  tool_input: { file_path: path.join(root, file) },
});

describe('refusedEdit', () => {
  it('refuses an edit to a file another member owns, naming the owner', async () => {
    expect(await refusedEdit(me(), pre('src/routes/login.ts'), mission)).toEqual({
      file: 'src/routes/login.ts',
      owner: 'api',
      reason: expect.stringMatching(/^api owns src\/routes\/login\.ts in this mission/),
    });
    expect(
      (await refusedEdit(me(), pre('src/routes/a.ipynb', 'NotebookEdit'), mission))?.owner,
    ).toBe('api');
  });

  it('lets through its own files, unowned files, other tools, and other events', async () => {
    expect(await refusedEdit(me(), pre('web/Form.tsx'), mission)).toBeNull();
    expect(await refusedEdit(me({ name: 'WEB' }), pre('web/Form.tsx'), mission)).toBeNull();
    expect(await refusedEdit(me(), pre('README.md'), mission)).toBeNull();
    expect(await refusedEdit(me(), pre('src/routes/login.ts', 'Read'), mission)).toBeNull();
    expect(
      await refusedEdit(
        me(),
        { ...pre('src/routes/login.ts'), hook_event_name: 'PostToolUse' },
        mission,
      ),
    ).toBeNull();
    // A path outside the worktree is not the mission's to judge.
    const outside: HookPayload = {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: path.join('D:', 'elsewhere', 'src', 'routes', 'x.ts') },
    };
    expect(await refusedEdit(me(), outside, mission)).toBeNull();
  });

  it('refuses an edit outside its own worktree in the repo or another flight’s (#171)', async () => {
    const api = path.join('D:', 'My Work', '.flights', 'shop', 'refunds-api');
    const director = path.join('D:', 'My Work', '.flights', 'shop', 'refunds-director');
    const guarded = [mission.repo, api, director];
    const at = (file: string): HookPayload => ({
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: file },
    });
    for (const file of [
      path.join(mission.repo, 'README.md'),
      path.join(api, 'web', 'Form.tsx'),
      path.join(director, 'notes.md'),
      path.join('..', 'refunds-api', 'src', 'x.ts'),
    ]) {
      const refused = await refusedEdit(me(), at(file), mission, guarded);
      expect(refused, file).toMatchObject({ file, owner: null });
      expect(refused?.reason).toMatch(/outside your own worktree/);
    }
    // Its own worktree, and a folder no flight of the mission works in, are not refused here.
    expect(
      await refusedEdit(me(), at(path.join(root, 'web', 'a.ts')), mission, guarded),
    ).toBeNull();
    expect(
      await refusedEdit(me(), at(path.join('D:', 'tmp', 'a.ts')), mission, guarded),
    ).toBeNull();
    // Nor is the Director, which merges in its own worktree.
    const dir = me({ role: 'director' });
    expect(await refusedEdit(dir, at(path.join(api, 'a.ts')), mission, guarded)).toBeNull();
  });

  it.runIf(process.platform === 'win32')(
    'knows a file named in the device form, \\\\.\\ (#473)',
    async () => {
      const api = path.join('D:', 'My Work', '.flights', 'shop', 'refunds-api');
      const at = (file: string): HookPayload => ({
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: file },
      });
      // Owned by another member in its own worktree.
      const owned = `\\\\.\\${path.join(root, 'src', 'routes', 'login.ts')}`;
      expect((await refusedEdit(me(), at(owned), mission))?.owner).toBe('api');
      // In a guarded folder, both slash forms.
      for (const file of [
        `\\\\.\\${path.join(api, 'a.ts')}`,
        `//./${path.join(mission.repo, 'README.md').replaceAll('\\', '/')}`,
      ]) {
        const refused = await refusedEdit(me(), at(file), mission, [mission.repo, api]);
        expect(refused?.reason, file).toMatch(/outside your own worktree/);
      }
    },
  );

  it('follows a junction from its worktree into another member’s (#171)', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fd-own-'));
    try {
      const mine = path.join(tmp, 'web');
      const theirs = path.join(tmp, 'api');
      mkdirSync(mine);
      mkdirSync(theirs);
      symlinkSync(theirs, path.join(mine, 'link'), 'junction');
      const edit: HookPayload = {
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: path.join(mine, 'link', 'a.ts') },
      };
      const member = me({
        cwd: mine,
        worktree: { repo: mission.repo, path: mine, branch: 'constellation/refunds/web' },
      });
      expect(await refusedEdit(member, edit, mission, [theirs])).toMatchObject({ owner: null });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('refuses an edit whose real place cannot be read in time, never lets it through (#432)', async () => {
    // A folder on the way does not answer (a share that has gone): a junction could lead out.
    const real = (p: string) => realPathWithin(p, 20, () => new Promise<string>(() => {}));
    const refused = await refusedEdit(me(), pre('web/Form.tsx'), mission, [], real);
    expect(refused).toMatchObject({
      file: expect.stringContaining('Form.tsx'),
      owner: null,
      slow: true,
    });
    expect(refused?.reason).toMatch(/could not tell in time where .*Form\.tsx really is/);
  });

  it('never refuses the Director, a flight of another mission, or with no mission', async () => {
    expect(
      await refusedEdit(me({ role: 'director' }), pre('src/routes/login.ts'), mission),
    ).toBeNull();
    expect(
      await refusedEdit(
        me({ constellation: { id: 'other', name: 'Other' } }),
        pre('src/routes/login.ts'),
        mission,
      ),
    ).toBeNull();
    expect(await refusedEdit(me(), pre('src/routes/login.ts'), undefined)).toBeNull();
  });

  it('says the Director is told, so the member does not wait for an answer', async () => {
    const reason = (await refusedEdit(me(), pre('src/routes/login.ts'), mission))?.reason;
    expect(reason).toMatch(/Ask the Flight Director with post_note/);
    expect(reason).toMatch(/the Director is told of this refusal and of your note/);
    expect(reason).toMatch(/you are told here if the file is opened to you/);
  });

  it('remembers refused edits, and gives back the ones a change of owners opens, once', () => {
    const refused = new RefusedEdits();
    refused.add(ID, 'web', 'src/routes/login.ts');
    refused.add(ID, 'Web', 'src/routes/login.ts');
    refused.add(ID, 'web', 'src/routes/logout.ts');
    refused.add(ID, 'docs', 'src/routes/login.ts');
    // Nothing changed: api still owns them all.
    expect(refused.opened(ID, mission.owners)).toEqual(new Map());
    // One file goes to web: open to web only.
    const toWeb = [...mission.owners, { path: 'src/routes/login.ts', member: 'WEB' }];
    expect(refused.opened(ID, toWeb)).toEqual(new Map([['Web', ['src/routes/login.ts']]]));
    // The folder goes to nobody: open to everyone still waiting, and then forgotten.
    const open = [{ path: 'web', member: 'web' }];
    expect(refused.opened(ID, open)).toEqual(
      new Map([
        ['web', ['src/routes/logout.ts']],
        ['docs', ['src/routes/login.ts']],
      ]),
    );
    expect(refused.opened(ID, open)).toEqual(new Map());
    for (let i = 0; i < MAX_REFUSED + 5; i++) refused.add(ID, 'web', `src/routes/${i}.ts`);
    expect(refused.opened(ID, []).get('web')).toHaveLength(MAX_REFUSED);
  });

  it('answers with Claude Code’s deny shape', () => {
    expect(denyAnswer('no')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'no',
      },
    });
  });
});
