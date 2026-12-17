import { loadBotContext, type BotContext } from '../src/bot/content.js';
import { routeMessage, type RouteOutput } from '../src/bot/router.js';
import { freshState, type LoadedSession } from '../src/bot/session.js';
import { applyContent, readContentFile } from '../src/content/load.js';
import type { ContentFile } from '../src/content/schema.js';
import { openDatabase, type DB } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import type { IncomingMessage, OutgoingMessage } from '../src/whatsapp/types.js';
import { TEST_PHONE } from './helpers.js';

/** Made-up content used by tests (stable, independent of the school's real content). */
export const SAMPLE_CONTENT_FILE = 'data/content/sample-content.json';
export const sampleContent = (): ContentFile => readContentFile(SAMPLE_CONTENT_FILE);

/** In-memory DB with migrations applied and the sample content loaded. */
export function sampleDb(content: ContentFile = sampleContent()): DB {
  const db = openDatabase(':memory:');
  runMigrations(db);
  applyContent(db, content);
  return db;
}

export function botContext(db: DB, retentionDays = 90): BotContext {
  return loadBotContext(db, { schoolName: 'EduVest', retentionDays });
}

let seq = 0;

/** Drives the pure router turn by turn, carrying session state like the pipeline does. */
export class Conversation {
  session: LoadedSession = { state: freshState(), isNew: true };
  last!: RouteOutput;

  constructor(public ctx: BotContext, public phone = TEST_PHONE) {}

  private run(message: Omit<IncomingMessage, 'id' | 'from' | 'timestamp'>): RouteOutput {
    this.last = routeMessage({
      message: { id: `t-${++seq}`, from: this.phone, timestamp: new Date().toISOString(), ...message },
      session: this.session,
      content: this.ctx,
    });
    this.session = { state: this.last.state, isNew: false };
    return this.last;
  }

  say(text: string) {
    return this.run({ type: 'text', text });
  }
  tap(replyId: string) {
    return this.run({ type: 'interactive', replyId });
  }
  /** Tap the option whose title starts with the given text. */
  tapTitle(title: string) {
    const opt = this.session.state.options.find((o) => o.title.startsWith(title));
    if (!opt) throw new Error(`No option "${title}" on screen ${this.session.state.screen}`);
    return this.tap(opt.id);
  }
  photo() {
    return this.run({ type: 'unsupported', unsupportedKind: 'image' });
  }
  /** Simulates the session expiring. */
  expire() {
    this.session = { state: freshState(), isNew: true };
  }
}

export function bodyOf(m: OutgoingMessage | undefined): string {
  if (!m) return '';
  if (m.type === 'text') return m.text;
  if (m.type === 'buttons' || m.type === 'list') return m.body;
  return '';
}

export function optionIds(m: OutgoingMessage | undefined): string[] {
  if (!m) return [];
  if (m.type === 'buttons') return m.buttons.map((b) => b.id);
  if (m.type === 'list') return m.sections.flatMap((s) => s.rows.map((r) => r.id));
  return [];
}

export function faqIdBySlug(ctx: BotContext, slug: string): number {
  const f = ctx.faqs.find((x) => x.slug === slug);
  if (!f) throw new Error(`no faq ${slug}`);
  return f.id;
}

/**
 * Starts at the (optional) topic list and taps EVERY option on EVERY reachable screen
 * (breadth-first, de-duplicated by screen signature). Every reply must be within WhatsApp
 * limits; every screen that offers taps must include a way back to the topic list (text-only
 * screens need none: the parent simply types the next question); and the SAMPLE warning must
 * be on every reply exactly when sample content is loaded.
 */
export function crawl(ctx: BotContext) {
  let n = 0;
  const route = (session: LoadedSession, replyId: string) =>
    routeMessage({
      message: { id: `c${n++}`, from: TEST_PHONE, timestamp: '2026-12-17T00:00:00Z', type: 'interactive', replyId },
      session,
      content: ctx,
    });

  const start = routeMessage({
    message: { id: 'start', from: TEST_PHONE, timestamp: '2026-12-17T00:00:00Z', type: 'text', text: 'menu' },
    session: { state: freshState(), isNew: true },
    content: ctx,
  });

  const seen = new Set<string>();
  const queue = [start];
  const allReplies: OutgoingMessage[] = [];
  const screens = new Set<string>();
  const deadEnds: string[] = [];
  const staleTaps: string[] = [];

  while (queue.length) {
    const current = queue.shift()!;
    allReplies.push(...current.replies);
    screens.add(current.state.screen);
    const key = JSON.stringify([current.state.screen, current.state.categoryId, current.state.faqId, current.state.page, current.state.options]);
    if (seen.has(key)) continue;
    seen.add(key);

    const offersTaps = current.state.options.length > 0;
    const reachesMenu = current.state.options.some((o) => o.id === 'menu') || current.state.screen === 'menu';
    if (offersTaps && !reachesMenu) deadEnds.push(`${current.state.screen} (no Main menu)`);

    for (const opt of current.state.options) {
      const next = route({ state: current.state, isNew: false }, opt.id);
      if (next.trace.outcome === 'menu:stale') staleTaps.push(`${opt.id} on ${current.state.screen}`);
      queue.push(next);
    }
  }
  return { seen, allReplies, screens, deadEnds, staleTaps };
}

