import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { EsmsError } from './errors.js';

/**
 * Signed requests (docs/esms-contract.md §3). The signed string is
 *   v1 \n METHOD \n path?query \n timestamp \n idempotency-key \n sha256hex(body)
 * keyed with the base64-decoded secret named by X-ESMS-Key-Id.
 */
export const MAX_CLOCK_SKEW_MS = 300_000;
const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export const sha256hex = (body: Buffer | string) => createHash('sha256').update(body).digest('hex');

export function signatureFor(secret: Buffer, method: string, path: string, timestamp: string, idempotencyKey: string, body: Buffer | string): string {
  const signed = ['v1', method.toUpperCase(), path, timestamp, idempotencyKey, sha256hex(body)].join('\n');
  return `v1=${createHmac('sha256', secret).update(signed).digest('hex')}`;
}

export interface SignedHeaders {
  keyId?: string | undefined;
  timestamp?: string | undefined;
  idempotencyKey?: string | undefined;
  signature?: string | undefined;
}

/** Throws EsmsError (400/401) unless the request is correctly signed and fresh. Returns the key id. */
export function verifySignedRequest(
  keys: ReadonlyMap<string, Buffer>,
  h: SignedHeaders,
  method: string,
  path: string,
  body: Buffer,
  now: Date,
): { keyId: string; idempotencyKey: string } {
  if (!h.keyId || !h.timestamp || !h.idempotencyKey || !h.signature) {
    throw new EsmsError(400, 'missing_header', 'X-ESMS-Key-Id, X-ESMS-Timestamp, Idempotency-Key and X-ESMS-Signature are required.');
  }
  if (!KEY_RE.test(h.idempotencyKey)) throw new EsmsError(400, 'missing_header', 'Idempotency-Key must be 16-64 characters [A-Za-z0-9_-].');
  const secret = keys.get(h.keyId);
  if (!secret) throw new EsmsError(401, 'unknown_key', 'Unknown signing key.');
  const at = TIMESTAMP_RE.test(h.timestamp) ? Date.parse(h.timestamp) : NaN;
  if (!Number.isFinite(at) || Math.abs(now.getTime() - at) > MAX_CLOCK_SKEW_MS) {
    throw new EsmsError(401, 'stale_timestamp', 'X-ESMS-Timestamp is missing, invalid or more than 5 minutes from server time.');
  }
  const expected = Buffer.from(signatureFor(secret, method, path, h.timestamp, h.idempotencyKey, body));
  const given = Buffer.from(h.signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new EsmsError(401, 'bad_signature', 'Signature does not match.');
  }
  return { keyId: h.keyId, idempotencyKey: h.idempotencyKey };
}

/** 60 requests a minute per signing key (contract §11). In memory: fine for one server. */
export class KeyRateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly perMinute = 60) {}

  /** Seconds to wait, or 0 when allowed. */
  check(keyId: string, nowMs: number): number {
    const recent = (this.hits.get(keyId) ?? []).filter((t) => nowMs - t < 60_000);
    if (recent.length >= this.perMinute) {
      this.hits.set(keyId, recent);
      return Math.max(1, Math.ceil((60_000 - (nowMs - recent[0]!)) / 1000));
    }
    recent.push(nowMs);
    this.hits.set(keyId, recent);
    return 0;
  }
}

/**
 * Counts failed signatures per address (audit A4). Over the limit, failures get 429 and are not
 * logged one by one. A correctly signed request is never refused because of it, so a flood of
 * bad requests through a shared proxy address can't lock ESMS out.
 */
export class FailureLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly perMinute = 20, private readonly maxAddresses = 10_000) {}

  /** Records a failure; true when this address is now over the limit. */
  record(address: string, nowMs: number): boolean {
    const recent = (this.hits.get(address) ?? []).filter((t) => nowMs - t < 60_000);
    recent.push(nowMs);
    if (!this.hits.has(address) && this.hits.size >= this.maxAddresses) this.hits.clear();
    this.hits.set(address, recent);
    return recent.length > this.perMinute;
  }
}
