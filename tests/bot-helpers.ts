import { loadBotContext, type BotContext } from '../src/bot/content.js';
import { routeMessage, type RouteOutput } from '../src/bot/router.js';
import { freshState, type LoadedSession } from '../src/bot/session.js';
import { applyContent, DEFAULT_CONTENT_FILE, readContentFile } from '../src/content/load.js';
import type { ContentFile } from '../src/content/schema.js';
import { openDatabase, type DB } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import type { IncomingMessage, OutgoingMessage } from '../src/whatsapp/types.js';
import { TEST_PHONE } from './helpers.js';

export const sampleContent = (): ContentFile => readContentFile(DEFAULT_CONTENT_FILE);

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
