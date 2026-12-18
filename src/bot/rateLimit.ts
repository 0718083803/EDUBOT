/**
 * Per-phone flood protection (in memory; EDUBOT runs as a single process).
 *
 * Each phone may send `limit` messages per rolling minute. The first message over the limit
 * gets ONE polite notice; further messages in that minute are dropped without a reply, so a
 * stuck phone or a spammer can't make EDUBOT send (and Meta bill) unlimited replies.
 * Keys are phone hashes, never raw numbers.
 */
export type RateDecision = 'allow' | 'notify' | 'drop';

export const RATE_LIMIT_NOTICE = "You're sending messages very quickly. Please wait a minute, then ask your question again.";

export class RateLimiter {
  private readonly hits = new Map<string, { times: number[]; notified: boolean }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly maxKeys = 50_000,
  ) {}

  check(key: string, now = Date.now()): RateDecision {
    const entry = this.hits.get(key) ?? { times: [], notified: false };
    entry.times = entry.times.filter((t) => now - t < this.windowMs);
    if (entry.times.length === 0) entry.notified = false;
    entry.times.push(now);
    this.hits.delete(key); // re-insert → Map order = least recently used first
    this.hits.set(key, entry);
    this.evict();
    if (entry.times.length <= this.limit) return 'allow';
    if (!entry.notified) {
      entry.notified = true;
      return 'notify';
    }
    return 'drop';
  }

  private evict(): void {
    while (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }
}
