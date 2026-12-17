import { z } from 'zod';

/**
 * Schema for the school content file (data/content/school-content.json).
 * Length limits mirror migration 002's CHECK constraints and WhatsApp's message limits.
 */

const slug = (max: number) =>
  z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lower-case letters, numbers and dashes only')
    .max(max);

const keyword = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .transform((k) => k.toLowerCase().replace(/\s+/g, ' '))
  .refine((k) => !k.includes(','), 'Keywords cannot contain commas');

export const faqSchema = z.object({
  slug: slug(80),
  title: z.string().trim().min(1).max(24),
  question: z.string().trim().min(1).max(120),
  answer: z.string().trim().min(1).max(880),
  keywords: z.array(keyword).max(40).default([]),
});

export const categorySchema = z.object({
  slug: slug(50),
  title: z.string().trim().min(1).max(24),
  description: z.string().trim().min(1).max(72).optional(),
  faqs: z.array(faqSchema).max(50),
});

const optionalText = (max: number) => z.string().trim().max(max).default('');

export const profileSchema = z.object({
  officePhone: optionalText(40),
  officeEmail: optionalText(120),
  officeHours: optionalText(120),
  schoolAddress: optionalText(200),
  schoolWebsite: optionalText(200),
});

export const contentFileSchema = z
  .object({
    /** true = placeholder content that must never be mistaken for official information. */
    sample: z.boolean(),
    profile: profileSchema,
    categories: z.array(categorySchema).min(1).max(30),
  })
  .superRefine((content, ctx) => {
    const seenCat = new Set<string>();
    const seenFaq = new Set<string>();
    content.categories.forEach((c, ci) => {
      if (seenCat.has(c.slug)) ctx.addIssue({ code: 'custom', path: ['categories', ci, 'slug'], message: `Duplicate topic slug "${c.slug}"` });
      seenCat.add(c.slug);
      c.faqs.forEach((f, fi) => {
        if (seenFaq.has(f.slug)) {
          ctx.addIssue({ code: 'custom', path: ['categories', ci, 'faqs', fi, 'slug'], message: `Duplicate FAQ slug "${f.slug}"` });
        }
        seenFaq.add(f.slug);
      });
    });
    for (const issue of sampleIssues(content)) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  });

export type ContentFile = z.infer<typeof contentFileSchema>;

// ───────────── Sample-content safety rules ─────────────

// Phone-like: starts with + or a leading 0, at least 9 digits (dates such as 2027-01-12 don't match).
const PHONE_LIKE = /(?:\+|\b0)\d[\d\s()-]{6,}\d/g;
const EMAIL_LIKE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_LIKE = /\bhttps?:\/\/[^\s)]+/gi;

/** Placeholder phone: digits after the country code are all zeros, e.g. +263 00 000 0000. */
export function isPlaceholderPhone(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  return /^(263)?0+$/.test(digits);
}

function isExampleDomain(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'example' || h.endsWith('.example') || h === 'example.com' || h === 'example.org';
}

interface PathIssue {
  path: (string | number)[];
  message: string;
}

/** Walks every string value in the file with its path. */
function* strings(value: unknown, path: (string | number)[] = []): Generator<[string, (string | number)[]]> {
  if (typeof value === 'string') yield [value, path];
  else if (Array.isArray(value)) for (let i = 0; i < value.length; i++) yield* strings(value[i], [...path, i]);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) yield* strings(v, [...path, k]);
}

/**
 * sample: true  → every phone/email/website must be an obvious placeholder that cannot reach anyone.
 * sample: false → the file must not still contain placeholder markers.
 */
export function sampleIssues(content: { sample: boolean }): PathIssue[] {
  const issues: PathIssue[] = [];
  for (const [text, path] of strings(content)) {
    if (path[0] === 'sample') continue;
    if (content.sample) {
      for (const m of text.match(PHONE_LIKE) ?? []) {
        if (m.replace(/\D/g, '').length >= 9 && !isPlaceholderPhone(m)) {
          issues.push({ path, message: 'Sample content may only use placeholder phone numbers like +263 00 000 0000' });
        }
      }
      for (const m of text.match(EMAIL_LIKE) ?? []) {
        if (!isExampleDomain(m.split('@')[1] ?? '')) {
          issues.push({ path, message: 'Sample content may only use .example email addresses' });
        }
      }
      for (const m of text.match(URL_LIKE) ?? []) {
        let host = '';
        try {
          host = new URL(m).hostname;
        } catch {
          /* invalid URL → treated as not a placeholder */
        }
        if (!isExampleDomain(host)) issues.push({ path, message: 'Sample content may only use .example websites' });
      }
    } else {
      if (/\.example\b/i.test(text)) issues.push({ path, message: 'Official content still contains a .example placeholder' });
      if (/000[\s-]?0000/.test(text)) issues.push({ path, message: 'Official content still contains a placeholder phone number' });
      if (/\bsample\b/i.test(text)) issues.push({ path, message: 'Official content still contains the word "sample"' });
    }
  }
  return issues;
}
