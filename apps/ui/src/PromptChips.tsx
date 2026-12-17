import { useBoard } from './store';

/**
 * The user's reusable prompts (Settings, Prompts; #607) as a row of chips above a prompt box. A
 * click fills the box through `onPick` and never sends, so what goes out is read first. Nothing
 * shows while the user has none.
 */
export function PromptChips({ onPick }: { onPick: (text: string) => void }) {
  const prompts = useBoard((s) => s.settings.flightPrompts);
  if (!prompts?.length) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled row of buttons, not a form fieldset
    <div className="mission-templates prompt-chips" role="group" aria-label="Your prompts">
      <span className="muted">Fill in</span>
      {prompts.map((p) => (
        <button key={p.name} type="button" title={p.text} onClick={() => onPick(p.text)}>
          {p.name}
        </button>
      ))}
    </div>
  );
}
