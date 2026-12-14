import { type SignInState, signInLevel, signInText } from '@fd/shared';
import { useEffect, useState } from 'react';
import { useBoard } from './store';

/** How often the time left is worked out again. */
const TICK_MS = 60_000;

/** What hovering the sign-in line says, for its level. */
export function signInTitle(state: SignInState, now: number): string {
  const level = signInLevel(state, now);
  const how = state.method ? ` (${state.method})` : '';
  if (level === 'now') {
    return state.loggedIn
      ? 'Claude Code needs a new sign-in: flights cannot start turns until you sign in. Click to sign in.'
      : 'Claude Code is not signed in: flights cannot start turns until you sign in. Click to sign in.';
  }
  if (level === 'soon') {
    return `Claude Code's sign-in${how} ends soon, and flights stop working when it does. Click to sign in again now.`;
  }
  return state.expiresAt === null
    ? `Claude Code is signed in${how}. Click to sign in again.`
    : `How long Claude Code's sign-in${how} lasts before it needs a new one. Click to sign in again.`;
}

/**
 * Claude Code's sign-in at the foot of the sidebar (docs/SPEC.md, Signing in): quiet while it is
 * good, amber when it ends within a day, red only once a sign-in is needed now. Clicking it opens
 * the sign-in flight. Nothing shows while the daemon does not know.
 */
export function SignInStatus() {
  const state = useBoard((s) => s.signIn);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const level = signInLevel(state, now);
  if (level === 'unknown') return null;
  return (
    <button
      type="button"
      className={`sign-in-status sign-in-${level}`}
      // Signing in is the user's alone (#482): window control refuses it.
      data-assistant-protected
      title={signInTitle(state, now)}
      onClick={() => useBoard.getState().openSignIn()}
    >
      <span className="sign-in-dot" aria-hidden="true" />
      {signInText(state, now)}
    </button>
  );
}
