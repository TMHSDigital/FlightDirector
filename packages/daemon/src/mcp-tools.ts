// What every MCP tool server in the daemon shares: the board's, the Director's, and the
// Assistant's tools answer the same way and check their arguments the same way.
import type { z } from 'zod';

/** What a tool call answers: text for the model, and whether it is an error. */
export interface ToolResult {
  text: string;
  isError?: boolean;
  /** A PNG as base64, for a tool that shows something. */
  image?: string;
}

/** Why a tool's arguments are refused, for the model: the first field that is wrong. */
export function badArguments(tool: string, error: z.ZodError): string {
  const issue = error.issues[0];
  const where = issue?.path.length ? issue.path.join('.') : 'the arguments';
  return `${tool} was called with wrong arguments: ${where}: ${issue?.message ?? 'invalid'}.`;
}

/**
 * A tool's arguments as its input schema leaves them, or why they are wrong: the one check the
 * board's tools and the Director's share (#343). A tool with no schema gets them as sent.
 */
export function toolArguments(
  inputs: Readonly<Record<string, z.ZodType>>,
  tool: string,
  args: Record<string, unknown>,
): { args: Record<string, unknown> } | { error: string } {
  if (!Object.hasOwn(inputs, tool)) return { args };
  const checked = (inputs[tool] as z.ZodType).safeParse(args);
  return checked.success
    ? { args: checked.data as Record<string, unknown> }
    : { error: badArguments(tool, checked.error) };
}
