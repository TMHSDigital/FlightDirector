import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FlightRegistry, type PtyLike } from './flights.js';
import { GitService } from './git.js';
import { SettingsStore } from './layouts.js';
import { createMissionServices, type MissionBase } from './mission-services.js';
import { MissionService } from './missions.js';
import { PermissionDesk } from './permissions.js';
import { RecentStore } from './recent.js';
import { ResumeLog } from './resume.js';
import { WorktreeService } from './worktrees.js';

const pty: PtyLike = {
  pid: 1,
  onData: () => ({ dispose: () => {} }),
  onExit: () => ({ dispose: () => {} }),
  write: () => {},
  resize: () => {},
  kill: () => {},
};

let dir: string;
let base: MissionBase;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd mission services '));
  base = {
    registry: new FlightRegistry(() => pty, { isDirectory: () => true }),
    resume: await ResumeLog.open(null),
    recent: new RecentStore(path.join(dir, 'recent.json')),
    worktrees: new WorktreeService(new GitService()),
    settings: new SettingsStore(null),
  };
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('createMissionServices (#303)', () => {
  it('makes what it is not given, and uses what it is', () => {
    const missions = new MissionService(null, null);
    const permissions = new PermissionDesk();
    const made = createMissionServices({ ...base, missions, permissions });
    expect(made.missions).toBe(missions);
    expect(made.permissions).toBe(permissions);
    expect(made.director.missions).toBe(missions);
    expect(made.director.outbox).toBe(made.outbox);
    expect(made.director.crew).toBe(made.crew);
    const fresh = createMissionServices(base);
    expect(fresh.missions).toBeInstanceOf(MissionService);
    expect(fresh.notes).not.toBe(made.notes);
  });

  it("starts a Director's member as any flight starts, Recent included", async () => {
    const made = createMissionServices(base);
    const flight = await made.director.create(dir, { name: 'api' });
    expect(base.registry.list().map((f) => f.id)).toEqual([flight.id]);
    expect((await base.recent.list()).map((r) => r.path)).toEqual([dir]);
  });

  it('can be disposed, more than once, with nothing pending', () => {
    const made = createMissionServices(base);
    made.inbox.tell('00000000-0000-4000-8000-000000000000', 'hello');
    expect(() => {
      made.dispose();
      made.dispose();
    }).not.toThrow();
  });
});
