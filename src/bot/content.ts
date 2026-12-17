import type { DB } from '../db/index.js';
import { getIntSetting, getSettings } from '../db/settings.js';

export interface Category {
  id: number;
  slug: string;
  title: string;
  description: string | null;
}

export interface Faq {
  id: number;
  slug: string;
  categoryId: number;
  title: string;
  question: string;
  answer: string;
  keywords: string[];
}

export interface Profile {
  officePhone: string;
  officeEmail: string;
  officeHours: string;
  schoolAddress: string;
  schoolWebsite: string;
}

/** Everything the (pure) router needs to know, read once per message. */
export interface BotContext {
  schoolName: string;
  /** Active topics, in display order. */
  categories: Category[];
  /** Active FAQs belonging to active topics, in display order. */
  faqs: Faq[];
  profile: Profile;
  /** content_is_sample = 1 → every reply carries a SAMPLE warning. */
  isSample: boolean;
  /** From config MESSAGE_LOG_RETENTION_DAYS (drives the actual purge). */
  retentionDays: number;
  /** From setting session_timeout_minutes. */
  sessionMinutes: number;
}

export const DEFAULT_SESSION_MINUTES = 30;

export function loadBotContext(db: DB, opts: { schoolName: string; retentionDays: number }): BotContext {
  const categories = (
    db
      .prepare('SELECT id, slug, title, description FROM faq_categories WHERE active = 1 ORDER BY sort_order, id')
      .all() as Array<{ id: number; slug: string; title: string; description: string | null }>
  ).map((c) => ({ ...c }));

  const faqs = (
    db
      .prepare(
        `SELECT f.id, f.slug, f.category_id AS categoryId, f.title, f.question, f.answer, f.keywords
         FROM faqs f JOIN faq_categories c ON c.id = f.category_id
         WHERE f.active = 1 AND c.active = 1
         ORDER BY c.sort_order, f.sort_order, f.id`,
      )
      .all() as Array<Omit<Faq, 'keywords'> & { keywords: string }>
  ).map((f) => ({ ...f, keywords: f.keywords.split(',').map((k) => k.trim()).filter(Boolean) }));

  const s = getSettings(db, ['office_phone', 'office_email', 'office_hours', 'school_address', 'school_website', 'content_is_sample']);

  return {
    schoolName: opts.schoolName,
    categories,
    faqs,
    profile: {
      officePhone: s.office_phone ?? '',
      officeEmail: s.office_email ?? '',
      officeHours: s.office_hours ?? '',
      schoolAddress: s.school_address ?? '',
      schoolWebsite: s.school_website ?? '',
    },
    isSample: s.content_is_sample === '1',
    retentionDays: opts.retentionDays,
    sessionMinutes: getIntSetting(db, 'session_timeout_minutes', DEFAULT_SESSION_MINUTES, 1, 24 * 60),
  };
}
