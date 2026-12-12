// File ownership in a mission (docs/SPEC.md, Flight Director, step 3): a member's edit to a file
// another member owns is refused before it happens, through the member's PreToolUse hook, with a
// reason the agent reads.
import path from 'node:path';
import { type FlightInfo, type HookPayload, ownerOf, sameMemberName } from '@fd/shared';
import { flightRoot } from './flights.js';
import type { MissionRecord } from './missions.js';
import { EDIT_TOOLS, editTarget, insideRoot, readings, realPath } from './touched.js';

/**
 * A refused edit: the file (repo-relative in the member's worktree, or as the member wrote it
 * when it is outside), who owns it (null for an edit outside the member's own worktree), and the
 * reason the member reads.
 */
export interface RefusedEdit {
  file: string;
  owner: string | null;
  reason: string;
}

/**
 * Whether a member's PreToolUse edit is refused: only for a member (never the Director) of a
 * known mission, editing a file in its worktree that another member owns, or a file outside its
 * own worktree in one of `guarded` (the mission's repo and the worktrees of its other flights,
 * #171). Null lets it through.
 */
export function refusedEdit(
  me: FlightInfo,
  payload: HookPayload,
  mission: MissionRecord | undefined,
  guarded: readonly string[] = [],
): RefusedEdit | null {
  if (payload.hook_event_name !== 'PreToolUse' || me.role === 'director' || !mission) return null;
  if (me.constellation?.id !== mission.id) return null;
  const root = flightRoot(me);
  const file = editTarget(root, payload);
  if (!file) return outsideEdit(root, payload, guarded);
  const owner = ownerOf(file, mission.owners);
  if (!owner || sameMemberName(owner, me.name ?? '')) return null;
  return {
    file,
    owner,
    reason: `${owner} owns ${file} in this mission, so you cannot edit it. Ask the Flight Director with post_note if it needs changing: the Director is told of this refusal and of your note, and you are told here if the file is opened to you, so carry on with your other work meanwhile. Or leave it to ${owner}.`,
  };
}

/**
 * An edit outside the member's own worktree that lands in a guarded folder (the mission's repo,
 * another mission flight's worktree), followed through links as the ownership check is.
 */
function outsideEdit(
  root: string,
  payload: HookPayload,
  guarded: readonly string[],
): RefusedEdit | null {
  if (!EDIT_TOOLS.has(payload.tool_name ?? '')) return null;
  const reported = payload.tool_input?.file_path ?? payload.tool_input?.notebook_path;
  if (!reported) return null;
  for (const reading of readings(reported)) {
    // Where it really is: a junction in the member's worktree can lead into a guarded one.
    const target = realPath(path.resolve(root, reading)) ?? path.resolve(root, reading);
    const place = guarded.find((g) => insideRoot(g, target) !== null);
    if (!place) continue;
    return {
      file: reported,
      owner: null,
      reason: `${reported} is outside your own worktree (${root}): it is in ${place}, which belongs to the mission's repo or another flight of this mission. Each member edits only in its own worktree, so you cannot edit it. Do the change in your worktree, or ask the Flight Director with post_note if it is needed elsewhere.`,
    };
  }
  return null;
}

/** Refused edits remembered per mission; older ones are forgotten. */
export const MAX_REFUSED = 200;

/**
 * The edits refused in each mission, kept in memory, so that a member can be told to retry when
 * a change of ownership opens a file it was refused.
 */
export class RefusedEdits {
  readonly #byMission = new Map<string, { member: string; file: string }[]>();

  add(missionId: string, member: string, file: string): void {
    const list = (this.#byMission.get(missionId) ?? []).filter(
      (r) => !(sameMemberName(r.member, member) && r.file === file),
    );
    this.#byMission.set(missionId, [...list, { member, file }].slice(-MAX_REFUSED));
  }

  /**
   * The refused files each member may edit under `owners` (nobody owns them now, or the member
   * does), by member. They are forgotten here: each is reported once.
   */
  opened(missionId: string, owners: MissionRecord['owners']): Map<string, string[]> {
    const open = new Map<string, string[]>();
    const still: { member: string; file: string }[] = [];
    for (const r of this.#byMission.get(missionId) ?? []) {
      const owner = ownerOf(r.file, owners);
      if (owner && !sameMemberName(owner, r.member)) still.push(r);
      else open.set(r.member, [...(open.get(r.member) ?? []), r.file]);
    }
    if (still.length > 0) this.#byMission.set(missionId, still);
    else this.#byMission.delete(missionId);
    return open;
  }
}

/** The PreToolUse answer that refuses the edit (Claude Code's hook output). */
export function denyAnswer(reason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}
