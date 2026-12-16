// Send feedback (docs/SPEC.md, Feedback; #396): GitHub's own new-issue page on this repo, filled
// in, opened in the user's browser. The user reads it and presses Submit there; the app writes
// nothing and runs no gh. Pure, so the page and its tests build the same link.
import { NEW_ISSUE_URL } from './links.js';
import { cutText } from './trim.js';

export const FEEDBACK_KINDS = ['bug', 'idea', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_TITLE_MAX = 200;
/** A link longer than this may be cut by the browser or GitHub, so the text is cut first. */
export const FEEDBACK_URL_MAX = 7000;

export interface Feedback {
  kind: FeedbackKind;
  title: string;
  text: string;
  /** What the app adds, shown to the user before it is sent (version, Windows, view); or null. */
  details: string | null;
}

const LABELS: Record<FeedbackKind, string> = {
  bug: 'bug,feedback',
  idea: 'enhancement,feedback',
  other: 'feedback',
};

/** The issue's body as GitHub will show it: the user's text, then the app's details. */
export function feedbackBody(f: Pick<Feedback, 'text' | 'details'>): string {
  const text = f.text.trim();
  return f.details ? `${text}\n\n---\n${f.details}` : text;
}

const CUT = '\n\n(The rest did not fit in the link: add it on GitHub before you submit.)';

/**
 * The new-issue link for this feedback. A body that would make the link too long is cut, and says
 * so, rather than lost by the browser.
 */
export function feedbackUrl(f: Feedback): string {
  const build = (text: string) => {
    const q = new URLSearchParams({
      title: cutText(f.title.trim(), FEEDBACK_TITLE_MAX),
      body: feedbackBody({ text, details: f.details }),
      labels: LABELS[f.kind],
    });
    return `${NEW_ISSUE_URL}?${q.toString()}`;
  };
  let text = f.text.trim();
  let url = build(text);
  if (url.length <= FEEDBACK_URL_MAX) return url;
  // Cut from the end until it fits; encoded text is longer than typed, so measure the link.
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build(`${cutText(text, mid)}${CUT}`).length <= FEEDBACK_URL_MAX) lo = mid;
    else hi = mid - 1;
  }
  text = `${cutText(text, lo)}${CUT}`;
  url = build(text);
  return url;
}

// A home folder (C:\Users\Jane, /Users/jane, /home/jane) or an email address: what the repo's
// own privacy check keeps out of tracked files, and what a public issue should not carry.
const HOME = /(?:[A-Za-z]:[\\/]+Users|(?<![\w.])\/(?:Users|home))[\\/]+[^\\/\s'"`)<>,;]+/i;
const EMAIL = /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/;

/** Why the text may say more than the user means to post publicly; empty when nothing shows. */
export function feedbackWarnings(text: string): string[] {
  const out: string[] = [];
  if (HOME.test(text))
    out.push('It has a path with your user folder in it, which shows your name.');
  if (EMAIL.test(text)) out.push('It has an email address in it.');
  return out;
}
