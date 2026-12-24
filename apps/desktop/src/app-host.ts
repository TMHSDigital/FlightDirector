// Electron main's side of connected apps (docs/SPEC.md, Connected apps; #691): it keeps each app's
// key in Windows' protected storage (safeStorage), which only the main process has, and, for
// acting alone, says which digits real keys typed. The daemon asks over its stdio.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { type AppHostAnswer, AppHostRequest, type AppProgram } from '@fd/shared';
import type { KeyWatch } from './real-keys.js';
import type { PressWatch } from './real-press.js';

/** The part of Electron's safeStorage this needs. */
export interface Protector {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(text: string): Promise<Buffer>;
  decryptStringAsync(bytes: Buffer): Promise<{ result: string }>;
}

export interface AppHostOptions {
  /** app-keys.json: each app's key, protected. */
  file: string;
  protector: Protector;
  keys: KeyWatch;
  /** Bring the board to the front, at a flight or as it is. */
  show: (flight: string | null) => void;
  presses: PressWatch;
  programOf: (port: number, ours: number) => AppProgram | null;
  /** Whether a debugger is, or can be, on this process. */
  debugged: () => boolean;
  /** Say something without a sound, outside the window. */
  tell: (text: string) => void;
}

/** Answers one line of the daemon's; null for a line that is not for this. */
export function createAppHost(options: AppHostOptions) {
  const { file, protector, keys, show, presses } = options;
  const read = (): Record<string, string> => {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw err;
    }
    const kept: unknown = JSON.parse(text);
    if (typeof kept !== 'object' || kept === null) throw new Error('app-keys.json is damaged');
    return Object.fromEntries(
      Object.entries(kept).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  };
  const write = (kept: Record<string, string>) => {
    writeFileSync(`${file}.new`, JSON.stringify(kept), { flush: true });
    renameSync(`${file}.new`, file);
  };
  const answer = async (request: AppHostRequest): Promise<Omit<AppHostAnswer, 'type' | 'id'>> => {
    switch (request.do) {
      case 'keys': {
        if (!(await protector.isAsyncEncryptionAvailable())) return { ok: false };
        const open: Record<string, string> = {};
        for (const [app, bytes] of Object.entries(read())) {
          try {
            open[app] = (await protector.decryptStringAsync(Buffer.from(bytes, 'base64'))).result;
          } catch {
            // Protected for another Windows account or PC: that app pairs again.
          }
        }
        return { ok: true, keys: open };
      }
      case 'keep': {
        if (!(await protector.isAsyncEncryptionAvailable())) return { ok: false };
        const bytes = await protector.encryptStringAsync(request.key);
        write({ ...read(), [request.app]: bytes.toString('base64') });
        return { ok: true };
      }
      case 'forget': {
        const { [request.app]: _gone, ...rest } = read();
        write(rest);
        return { ok: true };
      }
      case 'watch':
        return { ok: keys.start() };
      case 'unwatch':
        keys.stop();
        return { ok: true };
      case 'count':
        keys.count(request.on);
        return { ok: true };
      case 'show':
        show(request.flight);
        return { ok: true };
      case 'typed': {
        const typed = keys.take();
        return typed ? { ok: true, typed } : { ok: false };
      }
      case 'presses':
        if (request.on) return { ok: presses.start() };
        presses.stop();
        return { ok: true };
      case 'press': {
        const press = presses.take();
        return press === null ? { ok: false } : { ok: true, press };
      }
      case 'program': {
        const program = options.programOf(request.port, request.ours);
        return program ? { ok: true, program } : { ok: false };
      }
      case 'debugged':
        return { ok: true, debugged: options.debugged() };
      case 'tell':
        options.tell(request.text);
        return { ok: true };
    }
  };
  return async (line: string): Promise<string | null> => {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return null;
    }
    const request = AppHostRequest.safeParse(json);
    if (!request.success) return null;
    let result: Omit<AppHostAnswer, 'type' | 'id'>;
    try {
      result = await answer(request.data);
    } catch (err) {
      // Only what failed, never a key: this goes to daemon.log.
      console.error(`main: connected apps, ${request.data.do}: ${(err as Error).name}`);
      result = { ok: false };
    }
    return JSON.stringify({ type: 'app-host-answer', id: request.data.id, ...result });
  };
}
