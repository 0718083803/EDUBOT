/**
 * Interactive reply IDs. They come back from the user's device, so they are treated as
 * untrusted input: parsed strictly, and only acted on if offered on the current screen.
 */
export type ReplyAction =
  | { kind: 'menu' }
  | { kind: 'topics'; page: number }
  | { kind: 'category'; categoryId: number; page: number }
  | { kind: 'faq'; faqId: number }
  | { kind: 'contact' }
  | { kind: 'studentsSoon' }
  | { kind: 'help' };

export const ids = {
  menu: () => 'menu',
  topics: (page: number) => `topics:p${page}`,
  category: (categoryId: number, page = 1) => (page > 1 ? `cat:${categoryId}:p${page}` : `cat:${categoryId}`),
  faq: (faqId: number) => `faq:${faqId}`,
  contact: () => 'contact',
  studentsSoon: () => 'students:soon',
  help: () => 'help',
} as const;

const N = '([1-9]\\d{0,8})'; // positive integer, no leading zeros, bounded
const PAGE = '([1-9]\\d{0,2})';

const PATTERNS: Array<[RegExp, (m: RegExpMatchArray) => ReplyAction]> = [
  [/^menu$/, () => ({ kind: 'menu' })],
  [new RegExp(`^topics:p${PAGE}$`), (m) => ({ kind: 'topics', page: Number(m[1]) })],
  [new RegExp(`^cat:${N}(?::p${PAGE})?$`), (m) => ({ kind: 'category', categoryId: Number(m[1]), page: m[2] ? Number(m[2]) : 1 })],
  [new RegExp(`^faq:${N}$`), (m) => ({ kind: 'faq', faqId: Number(m[1]) })],
  [/^contact$/, () => ({ kind: 'contact' })],
  [/^students:soon$/, () => ({ kind: 'studentsSoon' })],
  [/^help$/, () => ({ kind: 'help' })],
];

export function parseReplyId(id: string | undefined): ReplyAction | null {
  if (!id || id.length > 64) return null;
  for (const [re, build] of PATTERNS) {
    const m = id.match(re);
    if (m) return build(m);
  }
  return null;
}
