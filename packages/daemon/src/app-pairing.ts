// The arithmetic of pairing an app (docs/SPEC.md, Connected apps; #691). Both sides are bound to
// their keys before either can know the six digits, so neither can try keys until the digits fit.
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  timingSafeEqual,
} from 'node:crypto';

const sha256 = (...parts: (string | Buffer)[]) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest();
};
export const hmac = (key: Buffer, ...parts: (string | Buffer)[]) => {
  const mac = createHmac('sha256', key);
  for (const part of parts) mac.update(part);
  return mac.digest();
};
export const b64 = (bytes: Buffer) => bytes.toString('base64url');
export const unb64 = (text: string) => Buffer.from(text, 'base64url');
export const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

// An X25519 key as Node reads it is these bytes and then the 32 raw ones.
const PUBLIC_HEAD = Buffer.from('302a300506032b656e032100', 'hex');
const PRIVATE_HEAD = Buffer.from('302e020100300506032b656e04220420', 'hex');

export interface PairKeys {
  secret: KeyObject;
  pub: Buffer;
}
/** Fresh keys, or, for recorded exchanges, those of `raw`. */
export function pairKeys(raw?: Buffer): PairKeys {
  const secret = raw
    ? createPrivateKey({ key: Buffer.concat([PRIVATE_HEAD, raw]), format: 'der', type: 'pkcs8' })
    : generateKeyPairSync('x25519').privateKey;
  const spki = createPublicKey(secret).export({ format: 'der', type: 'spki' });
  return { secret, pub: spki.subarray(PUBLIC_HEAD.length) };
}

export const commitOf = (pub: Buffer, nonce: Buffer) => sha256('fd-app-pair-commit-1', pub, nonce);

export interface Agreed {
  key: Buffer;
  digits: string;
}
/**
 * The key and the digits of one exchange, the same on both sides. Null when the other side's
 * public key makes the shared secret one that anybody knows.
 */
export function agree(
  mine: KeyObject,
  other: Buffer,
  app: { pub: Buffer; nonce: Buffer },
  host: { pub: Buffer; nonce: Buffer },
): Agreed | null {
  let shared: Buffer;
  try {
    shared = diffieHellman({
      privateKey: mine,
      publicKey: createPublicKey({
        key: Buffer.concat([PUBLIC_HEAD, other]),
        format: 'der',
        type: 'spki',
      }),
    });
  } catch {
    return null;
  }
  if (shared.every((byte) => byte === 0)) return null;
  const transcript = sha256('fd-app-pair-1', app.pub, app.nonce, host.pub, host.nonce);
  return {
    key: Buffer.from(hkdfSync('sha256', shared, transcript, 'fd-app-link-1', 32)),
    digits: String(sha256('digits', transcript).readUInt32BE(0) % 1_000_000).padStart(6, '0'),
  };
}
