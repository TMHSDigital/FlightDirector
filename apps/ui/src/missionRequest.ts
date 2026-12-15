// The Launch dialog's Mission form (docs/SPEC.md, Flight Director, step 1), kept pure so it can
// be tested: what the user fills in, and the request that starts the mission.
import {
  type CreateMissionRequest,
  MAX_MEMBER_CAP,
  MAX_MISSION_TEMPLATES,
  MAX_TEMPLATE_GOAL,
  MAX_TEMPLATE_NAME,
  type MissionPlan,
  type MissionTemplate,
  planProblem,
  type RepoDefaults,
  type RepoMissionDefaults,
  type SavedLaunch,
  type Settings,
} from '@fd/shared';
import { argsFor, flagValue, MODES, typedText } from './launchForm';

/** One member of a crew the user writes (Advanced, Write the crew yourself). */
export interface CrewRow {
  key: number;
  name: string;
  task: string;
  /** The files it owns, comma or line separated. */
  owns: string;
}

export interface MissionForm {
  /** The repo the mission works on, or null until one is chosen. */
  repo: string | null;
  goal: string;
  /** Advanced: everything below has a default. */
  name: string;
  base: string;
  mode: string;
  model: string;
  cap: string;
  testCommand: string;
  instructions: string;
  /** Land only once the Director has recorded a check of its branch's tip (#510). */
  requireCheck: boolean;
  writeCrew: boolean;
  crew: CrewRow[];
}

export const EMPTY_MISSION: MissionForm = {
  repo: null,
  goal: '',
  name: '',
  base: '',
  mode: '',
  model: '',
  cap: '',
  testCommand: '',
  instructions: '',
  requireCheck: false,
  writeCrew: false,
  crew: [],
};

/** The goal a written crew gets when the user leaves the goal empty. */
export const CREW_GOAL = "Complete each member's task, merge their work, test it, and land it.";

/** Owned files as typed: comma or line separated, trimmed, empty ones dropped. */
export function parseOwns(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** The request that starts this mission, or a message saying what to fix. */
export function missionRequest(f: MissionForm): CreateMissionRequest | string {
  if (!f.repo) return 'Choose the repo the mission works on.';
  const crew = f.writeCrew ? f.crew : [];
  if (f.writeCrew && crew.length === 0)
    return 'Add a member to the crew, or let the Director plan it.';
  for (const m of crew) {
    if (!m.name.trim()) return 'Give every member a name.';
    if (!m.task.trim()) return `Give ${m.name.trim()} a task.`;
  }
  const names = crew.map((m) => m.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) return 'Each member needs its own name.';
  const problem = planProblem({
    summary: '',
    members: crew.map((m) => ({ name: m.name.trim(), task: m.task.trim(), owns: [] })),
  });
  if (problem) return problem;
  const goal = f.goal.trim() || (f.writeCrew ? CREW_GOAL : '');
  if (!goal) return 'Say what the crew should do.';
  let cap: number | undefined;
  if (f.cap.trim()) {
    cap = Number(f.cap);
    if (!Number.isInteger(cap) || cap < 1 || cap > MAX_MEMBER_CAP) {
      return `Members at most is a whole number from 1 to ${MAX_MEMBER_CAP}.`;
    }
  }
  if (cap !== undefined && crew.length > cap) {
    return `The crew has ${crew.length} members, more than Members at most (${cap}).`;
  }
  const args = argsFor(f.mode, f.model);
  const plan: MissionPlan | undefined = crew.length
    ? {
        summary: 'Written by you.',
        members: crew.map((m) => ({
          name: m.name.trim(),
          task: m.task.trim(),
          owns: parseOwns(m.owns),
        })),
      }
    : undefined;
  return {
    repo: f.repo,
    goal,
    ...(f.name.trim() ? { name: f.name.trim() } : {}),
    ...(f.base.trim() ? { base: f.base.trim() } : {}),
    ...(args.length ? { args } : {}),
    ...(cap !== undefined ? { cap } : {}),
    ...(f.testCommand.trim() ? { testCommand: f.testCommand.trim() } : {}),
    ...(f.instructions.trim() ? { instructions: f.instructions.trim() } : {}),
    ...(f.requireCheck ? { requireCheck: true } : {}),
    ...(plan ? { crew: plan } : {}),
  };
}

/**
 * A saved constellation (from before missions) as a mission with its crew written: the members'
 * names and tasks, its name, base, and Claude options. Missions replaced manual constellations,
 * so these keep working.
 */
export function missionFromSavedConstellation(
  launch: SavedLaunch,
  nextKey: () => number,
): MissionForm {
  const first = launch.flights[0];
  return {
    ...EMPTY_MISSION,
    repo: first?.repoPath ?? null,
    name: launch.constellation?.name ?? launch.name,
    base: launch.constellation?.base ?? '',
    mode: flagValue(first?.claudeArgs, '--permission-mode'),
    model: flagValue(first?.claudeArgs, '--model'),
    instructions: launch.constellation?.brief ?? '',
    writeCrew: true,
    crew: launch.flights.map((t) => ({
      key: nextKey(),
      name: t.name,
      task: t.prompt ?? '',
      owns: '',
    })),
  };
}

/** A saved mission back in the form, to start again or change (the reverse of missionRequest). */
export function formFromRequest(req: CreateMissionRequest, nextKey: () => number): MissionForm {
  const crew = req.crew?.members ?? [];
  return {
    ...EMPTY_MISSION,
    repo: req.repo,
    goal: req.crew && req.goal === CREW_GOAL ? '' : req.goal,
    name: req.name ?? '',
    base: req.base ?? '',
    mode: flagValue(req.args, '--permission-mode'),
    model: flagValue(req.args, '--model'),
    cap: req.cap !== undefined ? String(req.cap) : '',
    testCommand: req.testCommand ?? '',
    instructions: req.instructions ?? '',
    requireCheck: req.requireCheck ?? false,
    writeCrew: crew.length > 0,
    crew: crew.map((m) => ({
      key: nextKey(),
      name: m.name,
      task: m.task,
      owns: m.owns.join(', '),
    })),
  };
}

/**
 * A new mission's form like a past one (#362): its goal and options, and its crew when it has one
 * (the daemon gives the crew only when the user wrote it; a mission planned by its Director is
 * planned again).
 */
export function formLikePast(req: CreateMissionRequest, nextKey: () => number): MissionForm {
  return formFromRequest(req, nextKey);
}

/** What the user writes out in a mission form: the goal, the instructions, and each member's task. */
export function missionTexts(f: MissionForm): string[] {
  return typedText([f.goal, f.instructions, ...f.crew.map((m) => m.task)]);
}

/** A new mission's form with the user's defaults from Settings in the fields still empty. */
export function withDefaults(f: MissionForm, defaults: Settings['missionDefaults']): MissionForm {
  return {
    ...f,
    cap: f.cap || (defaults?.cap !== undefined ? String(defaults.cap) : ''),
    mode: f.mode || (defaults?.mode ?? ''),
    model: f.model || (defaults?.model ?? ''),
  };
}

/** What a new mission in a repo starts from: the last mission there, and the repo's own defaults. */
export type RepoStart = RepoMissionDefaults & { base?: string | undefined };

/**
 * What a new mission in a repo starts from (#511): the repo's own defaults (Settings, Repos) where
 * it has them, else what its last mission used. Its standing instructions are not among them: the
 * daemon adds those to the Director's brief.
 */
export function repoStart(last: RepoMissionDefaults, own: RepoDefaults): RepoStart {
  return {
    ...last,
    ...(own.mode ? { mode: own.mode } : {}),
    ...(own.cap !== undefined ? { cap: own.cap } : {}),
    ...(own.testCommand ? { testCommand: own.testCommand } : {}),
    ...(own.base ? { base: own.base } : {}),
  };
}

/**
 * A new mission's form with what its repo starts from (docs/SPEC.md, Flight Director, step 7;
 * repoStart). Only fields the user has not changed are filled: ones still empty, or still
 * holding the Settings default. Resolves to the same form when nothing changes.
 */
export function withRepoDefaults(
  f: MissionForm,
  repo: RepoStart,
  defaults: Settings['missionDefaults'],
): MissionForm {
  const untouched = (value: string, fallback: string | undefined) =>
    value === '' || value === (fallback ?? '');
  const known = MODES.some((m) => m.value === repo.mode);
  const next = {
    ...f,
    mode: repo.mode && known && untouched(f.mode, defaults?.mode) ? repo.mode : f.mode,
    model: repo.model && untouched(f.model, defaults?.model) ? repo.model : f.model,
    cap:
      repo.cap !== undefined &&
      untouched(f.cap, defaults?.cap !== undefined ? String(defaults.cap) : undefined)
        ? String(repo.cap)
        : f.cap,
    testCommand: f.testCommand || repo.testCommand || '',
    instructions: f.instructions || repo.instructions || '',
    base: f.base || repo.base || '',
  };
  const same = (Object.keys(next) as (keyof MissionForm)[]).every((k) => next[k] === f[k]);
  return same ? f : next;
}

/** The fields a repo's start fills in a new mission's form. */
const REPO_FIELDS = ['mode', 'model', 'cap', 'testCommand', 'instructions', 'base'] as const;
type RepoField = (typeof REPO_FIELDS)[number];
/** What a repo's start put in the form, field by field. */
export type RepoFill = Partial<Pick<MissionForm, RepoField>>;

/**
 * The form with what the last repo's fill put there taken out again (#577): a field still holding
 * the value that fill gave it goes back to the Settings default, so another repo fills it as if
 * the first had not. A field the user changed since keeps their value.
 */
export function withoutRepoFill(
  f: MissionForm,
  filled: RepoFill,
  defaults: Settings['missionDefaults'],
): MissionForm {
  const fallback: Record<RepoField, string> = {
    mode: defaults?.mode ?? '',
    model: defaults?.model ?? '',
    cap: defaults?.cap !== undefined ? String(defaults.cap) : '',
    testCommand: '',
    instructions: '',
    base: '',
  };
  const next = { ...f };
  for (const key of REPO_FIELDS) {
    if (filled[key] !== undefined && f[key] === filled[key]) next[key] = fallback[key];
  }
  return next;
}

/** What `withRepoDefaults` changed between `before` and `after`, for withoutRepoFill later. */
export function repoFillOf(before: MissionForm, after: MissionForm): RepoFill {
  const filled: RepoFill = {};
  for (const key of REPO_FIELDS) if (after[key] !== before[key]) filled[key] = after[key];
  return filled;
}

/**
 * The user's templates with `template` added, or put in place of the one at `index`. A template
 * of the same name (any case) is replaced. A message instead when it cannot be saved.
 */
export function withTemplate(
  own: readonly MissionTemplate[],
  template: MissionTemplate,
  index: number | null = null,
): MissionTemplate[] | string {
  const name = template.name.trim();
  const goal = template.goal.trim();
  if (!name) return 'Give the template a name.';
  if (name.length > MAX_TEMPLATE_NAME)
    return `A template name is at most ${MAX_TEMPLATE_NAME} characters.`;
  if (!goal) return 'A template needs a goal.';
  if (goal.length > MAX_TEMPLATE_GOAL)
    return `A template goal is at most ${MAX_TEMPLATE_GOAL} characters.`;
  const rest = own.filter((t, i) => i !== index && t.name.toLowerCase() !== name.toLowerCase());
  if (rest.length >= MAX_MISSION_TEMPLATES) {
    return `You can keep ${MAX_MISSION_TEMPLATES} templates. Delete one in Settings first.`;
  }
  const at = index === null ? rest.length : Math.min(index, rest.length);
  return [...rest.slice(0, at), { name, goal }, ...rest.slice(at)];
}
