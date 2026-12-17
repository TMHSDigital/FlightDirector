// Reusable prompts for flights (#607): kept in Settings, filled into a prompt box by a chip. Pure,
// so it can be tested.
import {
  type FlightPrompt,
  MAX_FLIGHT_PROMPT_TEXT,
  MAX_FLIGHT_PROMPTS,
  MAX_TEMPLATE_NAME,
} from '@fd/shared';

/**
 * The user's prompts with `prompt` saved: a new one at the end (index null) or one changed in its
 * place. A name is used once, in any case. A string says what is wrong instead.
 */
export function withFlightPrompt(
  own: readonly FlightPrompt[],
  prompt: FlightPrompt,
  index: number | null = null,
): FlightPrompt[] | string {
  const name = prompt.name.trim();
  const text = prompt.text.trim();
  if (!name) return 'Give the prompt a name.';
  if (name.length > MAX_TEMPLATE_NAME) {
    return `A prompt's name is at most ${MAX_TEMPLATE_NAME} characters.`;
  }
  if (!text) return 'Write the prompt.';
  if (text.length > MAX_FLIGHT_PROMPT_TEXT) {
    return `A prompt is at most ${MAX_FLIGHT_PROMPT_TEXT} characters.`;
  }
  const rest = own.filter((p, i) => i !== index && p.name.toLowerCase() !== name.toLowerCase());
  if (rest.length >= MAX_FLIGHT_PROMPTS) {
    return `You can keep ${MAX_FLIGHT_PROMPTS} prompts. Delete one first.`;
  }
  const at = index === null ? rest.length : Math.min(index, rest.length);
  return [...rest.slice(0, at), { name, text }, ...rest.slice(at)];
}

/**
 * A box's text once a prompt's chip is clicked: the prompt alone in an empty box, or on a line of
 * its own after what is already there, so nothing typed is lost.
 */
export function filledWith(current: string, text: string): string {
  const kept = current.replace(/\s+$/, '');
  return kept === '' ? text : `${kept}\n${text}`;
}
