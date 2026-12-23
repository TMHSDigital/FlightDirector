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
export interface Acting {
  act(what: object): Promise<Message>;
  look(id: string): Promise<Message>;
  end(): void;
}
export function askToAct(
  link: Link,
  show: (digits: string) => void,
): Promise<(Acting & { left: number; grant: Buffer }) | null>;
export function resumeActing(
  link: Link,
  grant: Buffer,
  note?: (values: { bind: string }) => void,
): Promise<Acting | null>;
