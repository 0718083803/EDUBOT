import type { DB } from '../db/index.js';
import { redactQuestion } from '../db/unanswered.js';
import { hashPhone } from '../phone.js';

/**
 * Tester teaching. A tester (listed in TESTER_NUMBERS) who gets "I don't know" can reply
 * "teach: <the answer>". The bot saves it as a SUGGESTION for the school to approve or reject
 * with `npm run suggestions`. Suggestions are never used in replies, not even to the tester who
 * sent them: only the school's approval turns one into an answer.
 *
 * Privacy: the question is redacted like the unanswered record; only the tester's NAME is
 * stored; the text is never logged.
 */
export const TEACH_WINDOW_MINUTES = 30;
export const SUGGESTION_RETENTION_DAYS = 60;
export const MAX_TEACH_ANSWER = 880;

const TEACH_COMMAND = /^\s*teach\s*[:\-–]\s*([\s\S]*)$/i;

/** The answer text of a "teach: ..." message, or null when the message isn't one. */
export function parseTeach(text: string): string | null {
  const match = TEACH_COMMAND.exec(text);
  return match ? match[1]!.trim() : null;
}

export const TEACH_REPLIES = {
  saved: "Thanks! I've sent your answer to the school for approval. I won't use it until the school approves it.",
  noQuestion:
    'Please first ask the question I couldn\'t answer. Then, within 30 minutes, reply *teach:* followed by the correct answer.',
  empty: 'Please write the answer after *teach:*, for example: teach: Yes, the school has a football team.',
  tooLong: `That answer is too long for WhatsApp. Please keep it under ${MAX_TEACH_ANSWER} characters.`,
} as const;

export class Teaching {
  /** The last question each tester got no answer to. In memory only (gone on restart). */
  private readonly lastQuestion = new Map<string, { question: string; at: number }>();

  /**
   * testers: number → name, or 'all' (everyone may suggest; testing period). With 'all' a
   * suggestion is labelled "Tester" + 4 characters of the coded number, so the school can tell
   * suggestions from the same person apart without the number ever being stored.
   */
  constructor(
    private readonly testers: ReadonlyMap<string, string> | 'all',
    private readonly hashSecret = '',
  ) {}

  isTester(phone: string): boolean {
    return this.testers === 'all' || this.testers.has(phone);
  }

  private nameOf(phone: string): string | undefined {
    if (this.testers === 'all') return `Tester ${hashPhone(phone, this.hashSecret).slice(0, 4)}`;
    return this.testers.get(phone);
  }

  /** Remembers what a tester just asked that had no answer, so "teach:" knows what it answers. */
  remember(phone: string, questions: string[], now: Date): void {
    if (!this.isTester(phone) || questions.length === 0) return;
    this.lastQuestion.set(phone, { question: questions.join(' / '), at: now.getTime() });
  }

  /**
   * Handles a tester's "teach:" message (call inside the message transaction).
   * Returns the reply text, or null when the message is not a tester's teach command.
   */
  handle(db: DB, phone: string, text: string, now: Date): string | null {
    const tester = this.nameOf(phone);
    const answer = tester === undefined ? null : parseTeach(text);
    if (tester === undefined || answer === null) return null;
    if (!answer) return TEACH_REPLIES.empty;
    if (answer.length > MAX_TEACH_ANSWER) return TEACH_REPLIES.tooLong;

    const last = this.lastQuestion.get(phone);
    const question = last && now.getTime() - last.at <= TEACH_WINDOW_MINUTES * 60_000 ? redactQuestion(last.question) : '';
    if (!question) return TEACH_REPLIES.noQuestion;

    db.prepare('INSERT INTO teaching_suggestions (question, answer, tester, created_at) VALUES (?, ?, ?, ?)').run(
      question,
      answer,
      tester,
      now.toISOString(),
    );
    this.lastQuestion.delete(phone);
    return TEACH_REPLIES.saved;
  }
}
