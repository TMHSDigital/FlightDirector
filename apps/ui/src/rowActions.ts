// What a flight's row and a mission's heading offer in the flight list (docs/SPEC.md), kept pure
// so it can be tested. The sidebar's menu, its direct buttons, and the list view all read these,
// so they cannot drift.
import type { FlightInfo, MissionInfo } from '@fd/shared';
import { missionOver } from './constellation';
import { savableAsLaunch } from './launchForm';
import { flightLabel } from './layout';
import type { MenuItem } from './menuMath';
import { onPhone } from './phone';

export type FlightActionId =
  | 'signIn'
  | 'resume'
  | 'restart'
  | 'wake'
  | 'sleep'
  | 'sendPrompt'
  | 'popOut'
  | 'showPr'
  | 'remembered'
  | 'place'
  | 'rename'
  | 'saveAsLaunch'
  | 'handOff'
  | 'move'
  | 'mute'
  | 'handsOff'
  | 'cancelQueued'
  | 'continueAt'
  | 'cancelContinue'
  | 'stop'
  | 'stopClose'
  | 'close'
  | 'removeWorktree';

/**
 * A flight's actions for its state, in groups: starting it again and showing it, then its name and
 * alerts, and last the ones that end or remove something (never empty: Stop while it runs, Close
 * once it has exited).
 */
export function flightActionGroups(
  flight: FlightInfo,
  at: {
    /** Open in its own window already. */
    popped: boolean;
    /** A mission knows its Director and members by name, so they keep theirs. */
    inMission: boolean;
  },
): MenuItem<FlightActionId>[][] {
  const run: MenuItem<FlightActionId>[] = [];
  const own: MenuItem<FlightActionId>[] = [];
  const end: MenuItem<FlightActionId>[] = [];
  // Its turn failed because Claude Code is not signed in: signing in comes first (#335).
  if (flight.signedOut && !flight.signIn) {
    run.push({
      id: 'signIn',
      label: 'Sign in',
      title: 'Sign in to Claude Code in a tile running its own sign-in (claude auth login)',
    });
  }
  if (flight.exit) {
    if (!flight.worktreeRemoved) {
      run.push(
        flight.hasConversation && flight.sessionId
          ? {
              id: 'resume',
              label: 'Resume',
              title: 'Start this flight again with its conversation (claude --resume)',
            }
          : {
              id: 'restart',
              label: 'Start again',
              title:
                'Start this flight again with the same settings and folder; it has no conversation to resume',
            },
      );
    }
    end.push({ id: 'close', label: 'Close', title: 'Remove this flight from the list' });
    // Removing a worktree is done at the PC (docs/SPEC.md, Device access).
    if (flight.worktree && !flight.worktreeRemoved && !onPhone) {
      end.push({
        id: 'removeWorktree',
        label: 'Remove worktree',
        title: `Delete the worktree folder ${flight.worktree.path} (the branch ${flight.worktree.branch} stays)`,
      });
    }
  } else {
    if (flight.status === 'asleep' && !flight.waking) {
      run.push({
        id: 'wake',
        label: 'Wake',
        title:
          'Start its Claude Code again with its conversation (claude --resume). Opening it or prompting it does this too.',
      });
      // No way back: a new session in its place, with the prompt that was kept for it.
      if (flight.wakeFailed) {
        run.push({
          id: 'restart',
          label: 'Start again',
          title: `Start a new session in its place with the same settings and folder${flight.queued ? ', and the prompt kept for it' : ''}. Its conversation does not come along.`,
        });
      }
    }
    if ((flight.hooksMissing || flight.sessionStartMissing) && flight.promptPending) {
      run.push({
        id: 'sendPrompt',
        label: 'Send first prompt',
        title:
          "Type this flight's launch prompt now instead of waiting for Claude's SessionStart hook. If Claude is asking whether to trust this folder, answer that first.",
      });
    }
    if (!at.popped && !onPhone) {
      run.push({ id: 'popOut', label: 'Pop out', title: 'Open this flight in its own window' });
    }
    // Frees its memory now (#641); by itself it does so after the time in Settings.
    if (!at.inMission && canSleep(flight)) {
      end.push({
        id: 'sleep',
        label: 'Sleep',
        title:
          'End its Claude Code to free memory and keep the flight here. It wakes with its conversation when you open or prompt it.',
      });
    }
    // A finished run, in no mission: end it and take it off the list in one go (#247).
    if (!at.inMission && finished(flight)) {
      end.push({
        id: 'stopClose',
        label: 'Stop and close',
        title:
          'End this flight and remove it from the list, with Undo once it has stopped. Its worktree stays.',
      });
    }
    end.push({
      id: 'stop',
      label: 'Stop',
      title:
        'End this flight. If it has a conversation, you can resume it from here or after a restart.',
    });
  }
  // Without dragging: the board numbers its tiles and the user picks one (#260). A phone has one
  // tile, and no windows.
  if (!at.popped && !onPhone) {
    run.push({
      id: 'place',
      label: 'Show in tile...',
      title: 'Pick the tile to show this flight in, by click or number, instead of dragging it',
    });
  }
  // The chip on its row, for the keyboard (#643).
  if (flight.pr) {
    run.push({
      id: 'showPr',
      label: `Show pull request #${flight.pr.number}`,
      title: "Open the Git view at this branch's pull request and its checks",
    });
  }
  if (!at.inMission) {
    own.push({
      id: 'rename',
      label: 'Rename',
      title: 'Give this flight its own name; it is kept when the flight resumes',
    });
  }
  // Save as launch... (#443): at the PC only, as saving a launch is; a phone cannot save one.
  if (!at.inMission && savableAsLaunch(flight) && !onPhone) {
    own.push({
      id: 'saveAsLaunch',
      label: 'Save as launch...',
      title: 'Open Launch filled in with this flight, ready to save as a launch',
    });
  }
  // A fresh session on the same work (#508): of the user's own flights, and at the PC, where its
  // prompt can be read and edited.
  if (!at.inMission && savableAsLaunch(flight) && !onPhone) {
    own.push({
      id: 'handOff',
      label: 'Hand off to a new flight...',
      title:
        'Start a fresh session on this work, with a first prompt made of its branch, commits, changes, and last message',
    });
  }
  // Its work in one file for another PC (#687): the same flights, at the PC only.
  if (!at.inMission && savableAsLaunch(flight) && !onPhone) {
    own.push({
      id: 'move',
      label: 'Move to another computer...',
      title: 'Pack the work that is only on this computer into one file, to open on another PC',
      protect: true,
    });
  }
  // Stopped on the usage limit: go on once it resets (#363).
  if (
    flight.limit &&
    !flight.exit &&
    flight.continueAt === undefined &&
    flight.status !== 'asleep'
  ) {
    run.push({
      id: 'continueAt',
      label: 'Continue at...',
      title:
        'Type "continue" into this flight at a time you pick, such as when its usage limit resets',
    });
  }
  if (flight.continueAt !== undefined && !flight.exit) {
    own.push({
      id: 'cancelContinue',
      label: 'Cancel continue',
      title: 'Forget the "continue" scheduled for this flight',
    });
  }
  // The chip on its row, for the keyboard (#609). Taken back at the PC, where they are given.
  if (flight.remembered?.length && !onPhone) {
    own.push({
      id: 'remembered',
      label: `Remembered answers (${flight.remembered.length})...`,
      title: 'See what this flight may do without asking, from your Allow like this answers',
    });
  }
  if (flight.queued && !flight.exit) {
    own.push({
      id: 'cancelQueued',
      label: 'Cancel queued prompt',
      title:
        flight.status === 'asleep'
          ? 'Forget the prompt waiting to be typed once it is awake'
          : 'Forget the prompt waiting to be typed when its turn ends',
    });
  }
  if (!flight.exit) {
    own.push({
      id: 'mute',
      label: flight.muted ? 'Unmute' : 'Mute',
      title: flight.muted
        ? 'Turn Houston alerts back on for this flight'
        : 'No toast or tray alert for this flight',
      pressed: flight.muted,
    });
  }
  // The user keeps it to themselves (#538): the Assistant reads it and acts on it in no way. Kept
  // through a resume, so an ended flight offers it too.
  if (flight.role !== 'assistant' && !flight.signIn && !(flight.exit && flight.worktreeRemoved)) {
    own.push({
      id: 'handsOff',
      label: flight.handsOff ? 'Let the Assistant act on it' : 'Hands off for the Assistant',
      title: flight.handsOff
        ? 'The Assistant may prompt, stop, or close this flight again, within its limits'
        : 'The Assistant still reads this flight, but never prompts, stops, closes, or resumes it',
      pressed: flight.handsOff === true,
      protect: true,
    });
  }
  return [run, own, end].filter((g) => g.length > 0);
}

/** A flight whose run is over (done, idle, or asleep with nothing to do): nothing is lost by ending it now. */
export const finished = (flight: FlightInfo): boolean =>
  !flight.exit &&
  (flight.status === 'done' ||
    flight.status === 'idle' ||
    (flight.status === 'asleep' && !flight.waking && !flight.queued));

/** Whether Sleep is offered (#641); the daemon still says no, and why, to one that cannot. */
export const canSleep = (flight: FlightInfo): boolean =>
  !flight.exit &&
  (flight.status === 'done' || flight.status === 'idle') &&
  flight.role !== 'assistant' &&
  !flight.signIn &&
  flight.hasConversation &&
  flight.sessionId !== null &&
  !flight.queued &&
  flight.continueAt === undefined;

/** The actions a sidebar row keeps as buttons: Sign in when it failed for want of one, Wake while it sleeps, Stop while it runs, Resume or Start again after. */
const DIRECT: readonly FlightActionId[] = ['signIn', 'wake', 'stop', 'resume', 'restart'];

/** The one or two actions a sidebar row shows as buttons on hover; the rest are in its menu. */
export function directFlightActions(
  groups: readonly MenuItem<FlightActionId>[][],
): MenuItem<FlightActionId>[] {
  return groups.flat().filter((a) => DIRECT.includes(a.id));
}

/**
 * The action a key runs on a focused flight row (#205), when the flight offers it: F2 renames,
 * and Delete closes a flight that has ended.
 */
export function shortcutAction(
  groups: readonly MenuItem<FlightActionId>[][],
  key: string,
): FlightActionId | null {
  const offered = (id: FlightActionId) => groups.flat().some((a) => a.id === id);
  if (key === 'F2') return offered('rename') ? 'rename' : null;
  if (key !== 'Delete') return null;
  // A finished run that still runs is stopped and closed, after its question (#247).
  return offered('close') ? 'close' : offered('stopClose') ? 'stopClose' : null;
}

/** The flight actions that ask first, on the row itself (#207). Close does not: it offers Undo. */
export type AskedActionId = 'stop' | 'stopClose' | 'removeWorktree';

export const asksFirst = (id: FlightActionId): id is AskedActionId =>
  id === 'stop' || id === 'stopClose' || id === 'removeWorktree';

/** What a row asks before an action: the few words that show, and the whole question. */
export function flightConfirm(
  flight: FlightInfo,
  id: AskedActionId,
): { question: string; detail: string } {
  const name = flightLabel(flight);
  if (id === 'stop') {
    const busy = flight.status === 'working' ? ' It is working now and stops mid-turn.' : '';
    return {
      question: 'Stop?',
      detail: `Stop ${name}?${busy} You can resume it from the flight list.`,
    };
  }
  if (id === 'stopClose') {
    return {
      question: 'Stop and close?',
      detail: `Stop ${name} and remove it from the list? Undo brings it back, stopped, for a few seconds after.${flight.worktree ? ' Its worktree stays.' : ''}`,
    };
  }
  const branch = flight.worktree?.branch;
  return {
    question: 'Remove worktree?',
    detail: `Delete the worktree folder ${flight.worktree?.path ?? ''} of ${name}?${branch ? ` The branch ${branch} is kept.` : ''} If it has uncommitted changes, you are asked again before they are lost.`,
  };
}

/** What a mission's heading and its controls ask before Abandon. */
export function abandonConfirm(mission: Pick<MissionInfo, 'name' | 'base'>): {
  question: string;
  detail: string;
} {
  return {
    question: 'Abandon?',
    detail: `Abandon the mission ${mission.name}? Its Director and members are stopped, and its worktrees are removed (any with uncommitted changes is kept). Nothing lands on ${mission.base}. Work that was never merged stays on its branch.`,
  };
}

export type MissionActionId = 'open' | 'collapse' | 'abandon' | 'close';

/**
 * A mission heading's menu: its view and its group, then what ends or removes something (Abandon
 * until it is over, Close mission once it is and has exited flights to close).
 */
export function missionActionGroups(
  mission: Pick<MissionInfo, 'phase' | 'base'>,
  at: { collapsed: boolean; closable: number },
): MenuItem<MissionActionId>[][] {
  const end: MenuItem<MissionActionId>[] = [];
  if (!missionOver(mission)) {
    end.push({
      id: 'abandon',
      label: 'Abandon mission...',
      title: `Stop this mission for good: its flights stop and its worktrees are removed. Nothing lands on ${mission.base}; unmerged work stays on its branch.`,
    });
  }
  // In the menu, not on the row, so the row keeps its room for the name (#668).
  if (at.closable > 0) {
    end.push({
      id: 'close',
      label: 'Close mission',
      title: missionOver(mission)
        ? "Remove this mission's flights from the list. Its log is kept."
        : "Remove this mission's exited flights from the list. A flight still running stays. Its log is kept.",
    });
  }
  return [
    [
      {
        id: 'open',
        label: 'Open mission view',
        title: 'Its plan, crew, permissions, and log',
      },
      {
        id: 'collapse',
        label: at.collapsed ? 'Show flights' : 'Collapse',
        title: at.collapsed ? "Show this mission's flights" : 'Collapse this mission to one line',
      },
    ],
    ...(end.length > 0 ? [end] : []),
  ];
}
