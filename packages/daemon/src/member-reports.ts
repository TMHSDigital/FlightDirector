// What the Director hears when something happens to a member (docs/SPEC.md, Flight Director): a
// member's turn ends, ends on an API error, or its flight ends. Split out of director.ts (#398).

import { cutText, type FlightRecord, type HookPayload, memberLabel } from '@fd/shared';
import type { DirectorInbox, MemberOutbox } from './director-mail.js';
import { type FlightRegistry, turnErrorText } from './flights.js';
import { type MissionService, missionEnded } from './missions.js';

/** How much of a member's last message the Director is typed when its turn ends, in characters. */
export const MAX_TURN_REPORT = 4000;
/** How much of it the mission log line the user sees carries. */
export const MAX_LOGGED_REPORT = 300;
/** How much of it is kept for member_report. */
export const MAX_KEPT_REPORT = 100_000;

/** Each member flight's last message, by flight id, kept in memory for member_report. */
export type MemberReports = Map<string, string>;

/**
 * A member's last message as the Director is typed it: on one line, at most `max` characters,
 * and when it is cut, how much is missing and where to read it all.
 */
export function turnReport(message: string, member: string, max = MAX_TURN_REPORT): string {
  const line = message.trim().replace(/\s+/g, ' ');
  if (line.length <= max) return line;
  const shown = cutText(line, max);
  return `${shown} [cut here: ${line.length - shown.length} more characters; member_report("${member}") returns it all]`;
}

/**
 * At start: the members of a running mission that were in the middle of a turn when the last run
 * ended (Quit, or a crash) had that turn cut off, and nothing in this run would say so (#553). The
 * mission's log says which, and its Director is told to send them on once they are resumed.
 * `offers` are the resume banner's records, each saying whether it was in a turn (`busy`) and
 * whether an earlier start already said so (`cutOffTold`, #612). Resolves to the ids of the
 * records it told of, for the caller to mark.
 */
export async function tellCutOffCrews(
  missions: Pick<MissionService, 'get' | 'log'>,
  inbox: Pick<DirectorInbox, 'tell'>,
  offers: readonly FlightRecord[],
): Promise<string[]> {
  const cut = new Map<string, string[]>();
  const told: string[] = [];
  for (const r of offers) {
    if (!r.busy || r.cutOffTold || r.role === 'director' || !r.constellation) continue;
    const mission = missions.get(r.constellation.id);
    if (!mission || missionEnded(mission)) continue;
    cut.set(mission.id, [...(cut.get(mission.id) ?? []), r.name ?? 'a member']);
    told.push(r.id);
  }
  for (const [missionId, names] of cut) {
    const list = names.join(', ');
    await missions.log(missionId, {
      kind: 'mission',
      text: `FlightDirector stopped while ${list} ${names.length === 1 ? 'was' : 'were'} in the middle of a turn; that work was cut off and is not finished.`,
    });
    inbox.tell(
      missionId,
      `FlightDirector stopped while these members were in the middle of a turn: ${list}. Their turns were cut off and their work is not finished. Once they are resumed, send each one on with send_member.`,
    );
  }
  return told;
}

/**
 * At start: changes to a plan asked for in an earlier run that the Director has not answered yet.
 * The note telling it was held in memory, so it may never have been typed (#575): it is told
 * again, with what was asked.
 */
export function tellAskedChanges(
  missions: Pick<MissionService, 'list'>,
  inbox: Pick<DirectorInbox, 'tell'>,
): void {
  for (const r of missions.list()) {
    if (r.changesAskedAt === undefined || !r.plan || missionEnded(r)) continue;
    inbox.tell(
      r.id,
      `Before FlightDirector last stopped, the user asked for changes to the plan${r.changes ? `: ${r.changes}` : ''}\nPropose the changed plan with propose_plan.`,
    );
  }
}

/**
 * Tells a mission's Director what happens to its crew: a member finishing a turn (with its last
 * message, cut only when it is very long), or ending (exited, stopped, or crashed).
 */
export function wireDirectorNotes(
  registry: FlightRegistry,
  missions: MissionService,
  inbox: DirectorInbox,
  outbox: MemberOutbox,
  reports: MemberReports,
): void {
  const ended = new Set<string>();
  // A mission that landed or was abandoned hears nothing more of its crew, whose last turns end
  // as its cleanup stops them (#488).
  const current = (missionId: string) => {
    const mission = missions.get(missionId);
    return mission !== undefined && !missionEnded(mission);
  };
  registry.onChange(() => {
    const flights = registry.list();
    // A closed flight's report and its ended mark go with it.
    for (const id of reports.keys()) {
      if (!flights.some((f) => f.id === id)) reports.delete(id);
    }
    for (const id of ended) {
      if (!flights.some((f) => f.id === id)) ended.delete(id);
    }
    for (const f of flights) {
      const missionId = f.constellation?.id;
      if (!f.exit || ended.has(f.id) || f.role === 'director' || !missionId) continue;
      ended.add(f.id);
      // A landed mission's crew is stopped by its cleanup, which logs that itself.
      const mission = missions.get(missionId);
      if (!mission || missionEnded(mission)) continue;
      const how = f.stopped ? 'was stopped' : `exited (code ${f.exit.exitCode})`;
      inbox.tell(missionId, `${memberLabel(f)} ${how}.`);
      void missions.log(missionId, { kind: 'member', member: memberLabel(f), text: `It ${how}.` });
    }
  });
  // A member's turn that ended on an API error (a usage limit, an outage) sends StopFailure, not
  // Stop: the Director hears why, so the crew does not seem to stall for no reason (#300).
  registry.onHook((flightId: string, payload: HookPayload) => {
    if (payload.hook_event_name !== 'StopFailure') return;
    const f = registry.find(flightId);
    const missionId = f?.constellation?.id;
    if (!f || f.role === 'director' || !missionId || !current(missionId)) return;
    const why = turnErrorText(payload.error, payload.error_details);
    inbox.tell(
      missionId,
      `${memberLabel(f)}'s turn ended on an API error, not finished: ${why}. It is waiting; send_member it again when the error has passed.`,
    );
    void missions.log(missionId, {
      kind: 'member',
      member: memberLabel(f),
      text: `Its turn ended on an API error: ${why}`,
    });
  });
  registry.onHook((flightId: string, payload: HookPayload) => {
    if (payload.hook_event_name !== 'Stop') return;
    const f = registry.find(flightId);
    const missionId = f?.constellation?.id;
    if (!f || f.role === 'director' || !missionId || !current(missionId)) return;
    const message = payload.last_assistant_message?.trim() ?? '';
    if (message) reports.set(f.id, message.slice(0, MAX_KEPT_REPORT));
    const said = turnReport(message, memberLabel(f));
    const short = message.replace(/\s+/g, ' ').slice(0, MAX_LOGGED_REPORT);
    // A note held for it is typed first (once this Stop has made it done), so the Director
    // hears of the turn knowing the member is already on the next one.
    outbox.after(f.id, (typed) => {
      const then = typed
        ? ' and was then given the note held for it, so it is working again'
        : outbox.held(f.id) !== undefined
          ? ' (the note held for it is not typed yet)'
          : '';
      inbox.tell(missionId, `${memberLabel(f)} finished a turn${then}${said ? `: ${said}` : '.'}`);
    });
    void missions.log(missionId, {
      kind: 'member',
      member: memberLabel(f),
      text: `Finished a turn${short ? `: ${short}` : '.'}`,
    });
  });
}
