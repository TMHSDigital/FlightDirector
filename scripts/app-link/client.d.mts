import type { TLSSocket } from 'node:tls';

// biome-ignore lint/suspicious/noExplicitAny: whatever FlightDirector sends, as the tests read it
type Message = any;
export interface Link {
  socket: TLSSocket;
  send(message: unknown): void;
  next(type?: string | string[]): Promise<Message>;
}
export function connect(port: number, identity: string, key: Buffer, more?: object): Promise<Link>;
export function pair(
  port: number,
  app: string,
  show: (digits: string) => void,
): Promise<{ id: string; key: Buffer } | null>;
export function hello(
  port: number,
  id: string,
  key: Buffer,
  app: string,
  links?: number[],
): Promise<Link & { hello: Message }>;
export function answer(
  link: Link,
  card: string,
  what: object,
  heard: string,
  voice?: 'user' | 'unsure' | 'off',
): Promise<string | null>;
export function steer(
  link: Link,
  id: string,
  what: Record<string, unknown>,
  heard: string,
  voice?: 'user' | 'unsure' | 'off',
): Promise<{ result: string; say: string; flight: string | null } | null>;
