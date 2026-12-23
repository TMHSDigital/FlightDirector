// Reading and answering the daemon's HTTP requests: body limits, JSON in and out.
import type http from 'node:http';

// Saved layouts are the largest bodies: up to 50 dockview layouts of a few KB each.
export const MAX_BODY = 1024 * 1024;
// Hook posts carry tool input and output (a whole file Claude wrote, a large tool result).
export const MAX_HOOK_BODY = 16 * 1024 * 1024;
// How much of a larger hook post is kept, to find its event name in.
export const HOOK_HEAD = 64 * 1024;
// An edited file from the Files view: up to 2 MB of text, which JSON escaping can grow.
export const MAX_SAVE_BODY = 8 * 1024 * 1024;

// The renderer is a different origin (Vite dev server or file://). The token is the gate, not CORS.
export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};

const ownPageOnly = new WeakSet<http.ServerResponse>();
/** An answer no page of another origin may read: the listener for paired devices (#689). */
export const withoutCors = (res: http.ServerResponse): void => void ownPageOnly.add(res);
export const corsOf = (res: http.ServerResponse): Partial<typeof CORS> =>
  ownPageOnly.has(res) ? {} : CORS;

export interface Schema<T> {
  safeParse(data: unknown):
    | { success: true; data: T }
    | {
        success: false;
        /** A zod error lists the fields at fault in `issues`. */
        error: Error & { issues?: readonly { path: readonly PropertyKey[] }[] };
      };
}

/** Read and validate a JSON body, or answer 413 or 400 and return null. */
export async function readJson<T>(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  schema: Schema<T>,
  limit = MAX_BODY,
): Promise<T | null> {
  const raw = await readBody(req, limit);
  if (raw === null) {
    sendJson(res, 413, { error: 'The request is too large.' });
    return null;
  }
  return parseJson(res, raw, schema);
}

/**
 * Parse and validate JSON text, or answer 400 and return null. `refused` hears why, as `invalid
 * JSON` or the paths of the fields at fault: never the body itself.
 */
export function parseJson<T>(
  res: http.ServerResponse,
  raw: string,
  schema: Schema<T>,
  refused?: (why: string) => void,
): T | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    refused?.('invalid JSON');
    sendJson(res, 400, { error: 'The request is not valid JSON.' });
    return null;
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const fields = (parsed.error.issues ?? []).map((i) => i.path.map(String).join('.') || '(top)');
    refused?.(`fields at fault: ${[...new Set(fields)].join(', ') || 'unknown'}`);
    sendJson(res, 400, { error: parsed.error.message });
    return null;
  }
  return parsed.data;
}

/**
 * The body as text, or null if it is over `limit`. An oversized body is read to the end and
 * dropped, not cut off, so the client still gets an answer instead of a reset connection.
 */
export async function readBody(req: http.IncomingMessage, limit: number): Promise<string | null> {
  return (await readBodyOrHead(req, limit, 0)).text;
}

/** readBody, which for a body over `limit` also gives its first `headBytes` bytes as text. */
export function readBodyOrHead(
  req: http.IncomingMessage,
  limit: number,
  headBytes: number,
): Promise<{ text: string; head?: undefined } | { text: null; head: string }> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let chunks: Buffer[] = [];
    let head: string | null = null;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (head !== null) return;
      chunks.push(chunk);
      if (size > limit) {
        head = Buffer.concat(chunks).subarray(0, headBytes).toString('utf8');
        chunks = [];
      }
    });
    req.on('end', () =>
      resolve(
        head === null ? { text: Buffer.concat(chunks).toString('utf8') } : { text: null, head },
      ),
    );
    req.on('error', reject);
  });
}

/**
 * The event name from the start of a hook post too large to parse. Claude Code writes it before
 * the tool input and output that make a post large. A quote inside a JSON string is escaped, so
 * the same words in a file Claude wrote do not match.
 */
export function hookEventInHead(head: string): string | null {
  return /(?<!\\)"hook_event_name"\s*:\s*"([^"\\]{1,64})"/.exec(head)?.[1] ?? null;
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { ...corsOf(res), 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
