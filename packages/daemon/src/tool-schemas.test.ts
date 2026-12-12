// What every MCP tool tells the model about its arguments must agree with the zod schema that
// checks them (#306, #343). The lists stay hand-written, so the model sees short schemas: a field
// may leave out a limit zod enforces, but never state one zod does not.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ACT_INPUTS, ACT_TOOLS } from './assistant-acts.js';
import { ASSISTANT_INPUTS, ASSISTANT_TOOLS } from './assistant-tools.js';
import { BOARD_INPUTS, BOARD_TOOLS } from './board.js';
import { DIRECTOR_INPUTS, DIRECTOR_TOOLS } from './director.js';

type Schema = Record<string, unknown>;

/** Limits a listed field may state, each of which must be the one zod enforces. */
const LIMITS = ['enum', 'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems'];

/** Where `told` (the list) disagrees with `checked` (zod's own JSON Schema), one line each. */
function disagreements(told: Schema, checked: Schema, at: string): string[] {
  const out: string[] = [];
  if (told.type !== checked.type) out.push(`${at}: type ${told.type} but zod has ${checked.type}`);
  for (const key of LIMITS) {
    if (!(key in told)) continue;
    let zod = checked[key];
    // An integer above 0 is how zod writes "at least 1".
    if (key === 'minimum' && zod === undefined && typeof checked.exclusiveMinimum === 'number') {
      zod = checked.exclusiveMinimum + 1;
    }
    if (JSON.stringify(told[key]) !== JSON.stringify(zod)) {
      out.push(`${at}: ${key} ${JSON.stringify(told[key])} but zod has ${JSON.stringify(zod)}`);
    }
  }
  if (told.type === 'object') {
    const props = (told.properties ?? {}) as Record<string, Schema>;
    const zodProps = (checked.properties ?? {}) as Record<string, Schema>;
    const names = (s: Schema) => Object.keys((s.properties ?? {}) as object).sort();
    if (JSON.stringify(names(told)) !== JSON.stringify(names(checked))) {
      out.push(`${at}: fields ${names(told)} but zod has ${names(checked)}`);
    }
    const required = (s: Schema) => [...((s.required ?? []) as string[])].sort();
    if (JSON.stringify(required(told)) !== JSON.stringify(required(checked))) {
      out.push(`${at}: required ${required(told)} but zod has ${required(checked)}`);
    }
    for (const [name, field] of Object.entries(props)) {
      if (zodProps[name]) out.push(...disagreements(field, zodProps[name], `${at}.${name}`));
    }
  }
  if (told.type === 'array' && told.items && checked.items) {
    out.push(...disagreements(told.items as Schema, checked.items as Schema, `${at}[]`));
  }
  return out;
}

describe('MCP tool lists (#343)', () => {
  const tables = [
    ['Director', DIRECTOR_TOOLS, DIRECTOR_INPUTS],
    ['board', BOARD_TOOLS, BOARD_INPUTS],
    ['Assistant', ASSISTANT_TOOLS, ASSISTANT_INPUTS],
    ['Assistant acts', ACT_TOOLS, ACT_INPUTS],
  ] as const;

  for (const [label, tools, inputs] of tables) {
    it(`say only what the ${label} tools check`, () => {
      const checks = inputs as Readonly<Record<string, z.ZodType>>;
      const listed = (tools as readonly { name: string; inputSchema: unknown }[]).map(
        (t) => t.name,
      );
      // Every tool listed has its check, and every check is for a tool listed.
      expect(Object.keys(checks).sort()).toEqual([...listed].sort());
      const wrong = (tools as readonly { name: string; inputSchema: unknown }[]).flatMap((tool) =>
        disagreements(
          tool.inputSchema as Schema,
          z.toJSONSchema(checks[tool.name] as z.ZodType, { io: 'input' }) as Schema,
          tool.name,
        ),
      );
      expect(wrong).toEqual([]);
    });
  }

  it('notice a field the list gets wrong', () => {
    const checked = z.toJSONSchema(z.object({ text: z.string().max(10) }), { io: 'input' });
    const told = {
      type: 'object',
      properties: { text: { type: 'string', maxLength: 20 }, more: { type: 'string' } },
      required: ['text'],
    };
    expect(disagreements(told, checked as Schema, 'tool')).toEqual([
      'tool: fields more,text but zod has text',
      'tool.text: maxLength 20 but zod has 10',
    ]);
  });
});
