// The constellation board (docs/SPEC.md, Constellation, step 4): a small MCP server, hosted by the
// daemon, that lets each member of a constellation see what the others are doing and leave notes.
// Requests come from one member, authenticated by that flight's own hook token, so every answer
// is about that member's constellation only. Plain JSON-RPC over HTTP POST, no streaming.
import {
  type BoardNote,
  constellationOverlaps,
  type FlightInfo,
  MAX_NOTE,
  MAX_NOTES,
} from '@fd/shared';
import { z } from 'zod';
import { DIRECTOR_TOOLS } from './director.js';
import { toolArguments } from './mcp-tools.js';

export { MAX_NOTE, MAX_NOTES };

/** MCP protocol versions this server speaks; the newest is offered when a client asks for another. */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
export type Note = BoardNote;

/** Notes per constellation, kept in memory for the daemon's run. */
export class NoteBoard {
  readonly #notes = new Map<string, Note[]>();
  readonly #listeners = new Set<(constellationId: string, notes: Note[]) => void>();
  // Starts from the clock, so after a restart a member's read_notes `after` never hides new notes.
  #nextId = Date.now();

  post(constellationId: string, from: string, name: string, text: string, at: number): Note {
    const note = { id: this.#nextId++, from, name, text, at };
    const list = [...(this.#notes.get(constellationId) ?? []), note].slice(-MAX_NOTES);
    this.#notes.set(constellationId, list);
    for (const listener of this.#listeners) listener(constellationId, list);
    return note;
  }

  /** Called with a constellation's notes after each new one (the board shows them). */
  onPost(listener: (constellationId: string, notes: Note[]) => void): void {
    this.#listeners.add(listener);
  }

  /** Every constellation's notes, for a window that just subscribed. */
  all(): [string, Note[]][] {
    return [...this.#notes];
  }

  read(constellationId: string, after = 0): Note[] {
    return (this.#notes.get(constellationId) ?? []).filter((n) => n.id > after);
  }
}

const TOOLS = [
  {
    name: 'list_flights',
    description:
      'List the members of your constellation (the agents working on this repo with you): name, branch, and status. Yours is marked.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'what_is_everyone_doing',
    description:
      'What each member of your constellation is doing: its task, branch, status, the start of its last message, the files it has edited, files another member also edited, and files whose committed changes would conflict if merged. Check this before editing a file another member may own.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'post_note',
    description: `Leave a short note for the other members of your constellation (at most ${MAX_NOTE} characters), for example which files you are about to change or an interface you changed. In a mission the note is also typed to the Flight Director, so this is how you ask it for something.`,
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: MAX_NOTE } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_notes',
    description:
      'Read the notes members of your constellation have posted, oldest first. Pass after (a note id) to get only newer ones.',
    inputSchema: {
      type: 'object',
      properties: { after: { type: 'integer', minimum: 0 } },
      additionalProperties: false,
    },
  },
] as const;

/** Each board tool's arguments, checked before it runs, as TOOLS tells the model (#306). */
export const BOARD_INPUTS = {
  list_flights: z.object({}),
  what_is_everyone_doing: z.object({}),
  post_note: z.object({
    text: z.string().trim().max(MAX_NOTE, `A note is at most ${MAX_NOTE} characters`),
  }),
  read_notes: z.object({ after: z.number().int().min(0).optional() }),
} satisfies Record<(typeof TOOLS)[number]['name'], z.ZodType>;

/** The board's own tools, as MCP lists them, for tests. */
export const BOARD_TOOLS = TOOLS;

interface Context {
  /** The member asking. */
  me: FlightInfo;
  flights: readonly FlightInfo[];
  notes: NoteBoard;
  now: number;
  /** Runs a Director-only tool (director.ts); only passed for a mission's Director. */
  director?: (tool: string, args: Json) => Promise<{ text: string; isError?: boolean }>;
  /** Types a line to the mission's Director; only passed for a member of a running mission. */
  tellDirector?: (text: string) => void;
}

/** The Director-only tools' names, refused to everyone else. */
const DIRECTOR_TOOL_NAMES: ReadonlySet<string> = new Set(DIRECTOR_TOOLS.map((t) => t.name));

type Json = Record<string, unknown>;

// Not memberLabel: a launch's constellation has flights that may have no name, and for those
// the branch says more than the id.
const name = (f: FlightInfo) => f.name ?? f.worktree?.branch ?? f.id;

function members(ctx: Context): FlightInfo[] {
  const c = ctx.me.constellation?.id;
  return c ? ctx.flights.filter((f) => f.constellation?.id === c) : [];
}

function callTool(tool: string, sent: Json, ctx: Context): { text: string; isError?: boolean } {
  const c = ctx.me.constellation;
  if (!c) return { text: 'This flight is not in a constellation.', isError: true };
  // The handlers read only what the schema has checked, never what was sent (#343).
  const given = toolArguments(BOARD_INPUTS, tool, sent);
  if ('error' in given) return { text: given.error, isError: true };
  // Each case reads its own tool's arguments, as its schema typed them.
  const input = <K extends keyof typeof BOARD_INPUTS>(_tool: K) =>
    given.args as z.output<(typeof BOARD_INPUTS)[K]>;
  const list = members(ctx);
  const nameOf = (id: string | null) =>
    id === null
      ? (ctx.me.worktree?.base ?? 'the base')
      : name(list.find((f) => f.id === id) ?? ({ id } as FlightInfo));
  switch (tool) {
    case 'list_flights':
      return {
        text: JSON.stringify({
          constellation: c.name,
          members: list.map((f) => ({
            name: name(f),
            you: f.id === ctx.me.id,
            branch: f.worktree?.branch ?? null,
            status: f.status,
          })),
        }),
      };
    case 'what_is_everyone_doing': {
      const overlaps = constellationOverlaps(list);
      return {
        text: JSON.stringify({
          constellation: c.name,
          base: ctx.me.worktree?.base ?? null,
          members: list.map((f) => ({
            name: name(f),
            you: f.id === ctx.me.id,
            task: f.task ?? null,
            branch: f.worktree?.branch ?? null,
            status: f.status,
            lastMessage: f.summary ?? null,
            filesEdited: f.touched ?? [],
            alsoEditedByOthers: (overlaps.get(f.id) ?? []).map((o) => ({
              file: o.file,
              by: o.with.map(nameOf),
            })),
            wouldConflictIfMerged: (f.conflicts ?? []).map((x) => ({
              with: nameOf(x.with),
              files: x.files,
            })),
          })),
        }),
      };
    }
    case 'post_note': {
      const { text } = input('post_note');
      if (!text) return { text: 'A note needs text.', isError: true };
      const note = ctx.notes.post(c.id, ctx.me.id, name(ctx.me), text, ctx.now);
      // A mission's Director does not poll the notes: each one is typed to it, in full, on one
      // line as turn reports are, so no line of a note can pass for one of FlightDirector's own.
      ctx.tellDirector?.(`${name(ctx.me)} left a note: ${text.replace(/\s+/g, ' ')}`);
      return {
        text: JSON.stringify({
          posted: note.id,
          ...(ctx.tellDirector ? { directorTold: true } : {}),
        }),
      };
    }
    case 'read_notes': {
      const after = input('read_notes').after ?? 0;
      return {
        text: JSON.stringify({
          notes: ctx.notes.read(c.id, after).map((n) => ({
            id: n.id,
            from: n.name,
            you: n.from === ctx.me.id,
            text: n.text,
            at: new Date(n.at).toISOString(),
          })),
        }),
      };
    }
    default:
      return { text: `Unknown tool: ${tool}`, isError: true };
  }
}

const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
});

/** What one MCP endpoint serves: its instructions, its tools, and how a tool call is answered. */
export interface McpServer {
  instructions: string;
  tools: readonly object[];
  /** `image`: a PNG as base64, sent beside the text (the Assistant's window_look). */
  call: (tool: string, args: Json) => Promise<{ text: string; isError?: boolean; image?: string }>;
}

/**
 * Answer one JSON-RPC message for an MCP endpoint, or null for a notification (which gets 202 and
 * no body). Batches are refused, as MCP over HTTP no longer allows them.
 */
export async function serveMcp(message: unknown, server: McpServer): Promise<Json | null> {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return rpcError(null, -32600, 'Invalid request');
  }
  const msg = message as Json;
  const { id, method } = msg;
  if (typeof method !== 'string') return rpcError(id, -32600, 'Invalid request');
  // A notification (no id), such as notifications/initialized, needs no answer.
  if (id === undefined) return null;
  const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Json;
  const result = (value: unknown) => ({ jsonrpc: '2.0', id, result: value });
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return result({
        protocolVersion:
          typeof asked === 'string' && PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'flightdirector', version: '1' },
        instructions: server.instructions,
      });
    }
    case 'ping':
      return result({});
    case 'tools/list':
      return result({ tools: server.tools });
    case 'tools/call': {
      const tool = typeof params.name === 'string' ? params.name : '';
      const args = (
        typeof params.arguments === 'object' && params.arguments !== null ? params.arguments : {}
      ) as Json;
      const out = await server.call(tool, args);
      return result({
        content: [
          { type: 'text', text: out.text },
          ...(out.image ? [{ type: 'image', data: out.image, mimeType: 'image/png' }] : []),
        ],
        ...(out.isError ? { isError: true } : {}),
      });
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/** Answer one JSON-RPC message from a constellation member (see serveMcp). */
export function handleMcp(message: unknown, ctx: Context): Promise<Json | null> {
  const director = ctx.me.role === 'director' ? ctx.director : undefined;
  return serveMcp(message, {
    instructions: director
      ? 'You are the Flight Director of a FlightDirector mission. Plan with propose_plan, wait for the user to approve it, start members with start_member, follow them with crew_status, and land the merged, tested result with land. When you need a decision from the user, ask with the AskUserQuestion tool, never with a list of questions in text.'
      : 'You are one of several agents working on this repo at once (a FlightDirector constellation). Use what_is_everyone_doing before editing shared files, and post_note to tell the others about changes that affect them.',
    tools: director ? [...TOOLS, ...DIRECTOR_TOOLS] : TOOLS,
    call: async (tool, args) =>
      DIRECTOR_TOOL_NAMES.has(tool)
        ? director
          ? director(tool, args)
          : { text: "Only the mission's Flight Director can use this tool.", isError: true }
        : callTool(tool, args, ctx),
  });
}
