import { createHmac } from 'node:crypto';
import { z } from 'zod';

/** E.164: '+', country code not starting with 0, 8–15 digits total. */
export const E164_REGEX = /^\+[1-9]\d{7,14}$/;

export const phoneSchema = z
  .string()
  .trim()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(E164_REGEX, 'Phone number must be in international format, e.g. +263770000001'));

/**
 * One-way, keyed hash of a phone number for metadata logs. Lets us count/correlate
 * messages per user without storing the number itself.
 */
export function hashPhone(phone: string, secret: string): string {
  return createHmac('sha256', secret).update(phone).digest('hex');
}
