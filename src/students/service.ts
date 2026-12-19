import type { BotContext } from '../bot/content.js';
import { text } from '../bot/messages.js';
import { asksForStudentRecords, CONTACT, GREETINGS, HELP, MENU, type RouteOutput } from '../bot/router.js';
import { normalizeText } from '../bot/search.js';
import type { LoadedSession, SessionState } from '../bot/session.js';
import type { DB } from '../db/index.js';
import { getIntSetting } from '../db/settings.js';
import type { IncomingMessage, OutgoingMessage } from '../whatsapp/types.js';
import {
  canView, childrenOf, findGuardian, hasConsent, isGuardianHeld, logAccess, recordConsent, type AccessMode,
  type Child, type Guardian, type RecordType,
} from './access.js';
import { recordText } from './records.js';
import { receiptsData, reportCardData, type DocumentJob } from '../documents/data.js';
import { emitGuardianFeedback } from '../esms/feedback.js';
import { checkCode, hasActiveCode, isVerificationCurrent, normaliseCode } from './verification.js';

/**
 * Phase 3 student services conversation: verify → consent → choose child → records.
 * Runs before normal question handling when STUDENT_SERVICES_ENABLED; returns null for any
 * message that isn't part of it, so the normal bot answers.
 *
 * Security rules (approved plan):
 *  - every record request goes through canView() — the session only remembers the step;
 *  - one generic message for numbers that aren't registered (says nothing about any learner);
 *  - only first name and class are shown in lists; never codes, never other families' learners;
 *  - nothing here reaches the unanswered record or tester teaching;
 *  - logs get outcome labels only (no names, numbers, codes or record content).
 */

type Stu = NonNullable<SessionState['stu']>;

export interface StudentInput {
  db: DB;
  message: IncomingMessage;
  session: LoadedSession;
  content: BotContext;
  now: Date;
  secret: string;
  /** Demo-only unless the real-data gate is open (STUDENT_DATA_APPROVAL_REF + SECURITY_REVIEW_REF). */
  mode: AccessMode;
  /** Can this WhatsApp connection send PDFs? (documents stage: linked and simulator yes, Meta not yet) */
  documents?: boolean;
}

const RECORD_WORDS: Array<[RecordType, RegExp]> = [
  ['results', /\b(results?|reports?|marks?|grades?|scores?|position|exam results?)\b/],
  ['fees', /\b(fees?|balance|owe|owing|paid|payment|arrears?)\b/],
  ['attendance', /\b(attendance|absent|absence|present|late|register)\b/],
];
const LABEL: Record<RecordType, string> = { results: 'results', fees: 'fee balance', attendance: 'attendance' };
const YES = new Set(['yes', 'y', 'yebo', 'ehe', 'hongu', 'ok', 'okay', 'i agree', 'agree', 'continue']);
const NO = new Set(['no', 'n', 'kwete', 'cha', 'no thanks', 'cancel']);
const WITHDRAW = /\b(stop records|withdraw consent|stop student services)\b/;
const OTHER_CHILD = /\b(other|another|different|change|switch) (child|learner|kid)\b/;
const START = /\b(verify|my child'?s? records|student services|child'?s records)\b/;
// After a record is shown: "pdf" / "report card" → the report card as a PDF; "receipts" → receipt PDFs.
const RECEIPT_WORDS = /\b(receipts?|send my receipts)\b/;
const PDF_WORDS = /\b(pdf|report card|send as pdf)\b/;
export function documentFrom(typed: string): RecordType | undefined {
  if (RECEIPT_WORDS.test(typed)) return 'fees';
  if (PDF_WORDS.test(typed)) return 'results';
  return undefined;
}

export function recordTypeFrom(typed: string): RecordType | undefined {
  return RECORD_WORDS.find(([, re]) => re.test(typed))?.[0];
}

export class StudentServices {
  constructor(
    private readonly secret: string,
    private readonly mode: AccessMode = { realDataAllowed: false },
  ) {}

  handle(input: Omit<StudentInput, 'secret' | 'mode'>): RouteOutput | null {
    return new Turn({ ...input, secret: this.secret, mode: this.mode }).run();
  }

  /** Called when the normal bot recognised a record request it can't answer from FAQs. */
  startRecords(input: Omit<StudentInput, 'secret' | 'mode'>): RouteOutput {
    return new Turn({ ...input, secret: this.secret, mode: this.mode }).startFor(input.message.type === 'text' ? normalizeText(input.message.text ?? '') : '');
  }
}

class Turn {
  private readonly replies: OutgoingMessage[] = [];
  private readonly jobs: DocumentJob[] = [];
  private readonly stu: Stu | undefined;
  /** The parent asked for the PDF version of the record (only in the record step). */
  private wantsDocument = false;

  constructor(private readonly i: StudentInput) {
    this.stu = i.session.isNew ? undefined : i.session.state.stu;
  }

  run(): RouteOutput | null {
    const { message } = this.i;
    if (message.type === 'interactive') {
      const offered = !this.i.session.isNew && this.i.session.state.options.some((o) => o.id === message.replyId);
      return message.replyId === 'students:soon' && offered ? this.start(undefined) : null;
    }
    if (message.type !== 'text' || !message.text) return null;
    const raw = message.text;
    const typed = normalizeText(raw);
    if (!typed || GREETINGS.has(typed) || MENU.has(typed) || HELP.has(typed) || CONTACT.has(typed)) return null;

    if (WITHDRAW.test(typed)) return this.withdraw();

    // The parent typed the office's code straight away: accept it if THIS number has a code waiting.
    if (this.stu?.step !== 'code' && normaliseCode(raw)) {
      const g = this.guardian();
      if (g && hasActiveCode(this.i.db, g.id, this.i.now)) return this.code(normaliseCode(raw)!);
    }

    switch (this.stu?.step) {
      case 'code': {
        const code = normaliseCode(raw);
        if (code) return this.code(code);
        if ((raw.match(/\d/g) ?? []).length >= 4) return this.say('Please type the 6-digit code the school office gave you, for example 123456.', this.stu, 'students:code-format');
        break;
      }
      case 'consent':
        if (YES.has(typed)) return this.consent(true);
        if (NO.has(typed)) return this.consent(false);
        break;
      case 'child': {
        const child = this.pickChild(typed);
        if (child) return this.next({ ...this.stu, childId: child.studentId });
        const want = recordTypeFrom(typed);
        if (want) return this.next({ ...this.stu, want });
        break;
      }
      case 'record': {
        if (OTHER_CHILD.test(typed)) return this.next({ step: 'child' }, true);
        const doc = documentFrom(typed);
        if (doc && typed.split(' ').length <= 5) {
          if (!this.i.documents) return this.say(`PDF copies aren't available on this WhatsApp number yet. Please ask the school office on ${this.office()}.`, this.stu, 'students:pdf-unavailable');
          this.wantsDocument = true;
          return this.next({ ...this.stu, want: doc });
        }
        const want = recordTypeFrom(typed);
        if (want && typed.split(' ').length <= 4) return this.next({ ...this.stu, want });
        break;
      }
    }
    if (asksForStudentRecords(typed) || START.test(typed)) return this.start(recordTypeFrom(typed));
    return null; // not a student-services message: the normal bot answers
  }

  // ───────── steps ─────────

  startFor(typed: string): RouteOutput {
    return this.start(recordTypeFrom(typed));
  }

  private start(want: RecordType | undefined): RouteOutput {
    const g = this.guardian();
    if (!g) return this.unregistered();
    if (g.status !== 'verified' || !isVerificationCurrent(this.i.db, g.id, this.i.now)) {
      if (hasActiveCode(this.i.db, g.id, this.i.now)) {
        return this.say(
          "To protect learners' information, please type the 6-digit code the school office gave you.",
          { step: 'code', ...(want ? { want } : {}) },
          'students:ask-code',
        );
      }
      logAccess(this.i.db, { guardianId: g.id, type: 'access', outcome: 'not_verified' }, this.i.now);
      return this.say(
        `To see your child's records, you first need a verification code from the school office. Please contact the office on ${this.office()} and ask for a student-services code.`,
        undefined,
        'students:need-code',
      );
    }
    return this.next({ step: 'record', ...(want ? { want } : {}) });
  }

  private code(code: string): RouteOutput {
    const g = this.guardian();
    if (!g) return this.unregistered();
    const check = checkCode(this.i.db, this.i.secret, g.id, code, this.i.now);
    const outcome = check.result === 'ok' ? 'code_ok' : check.result === 'wrong' ? 'code_wrong' : check.result === 'locked' ? 'code_locked' : check.result === 'expired' ? 'code_expired' : 'no_code';
    logAccess(this.i.db, { guardianId: g.id, type: 'verification', outcome }, this.i.now);
    switch (check.result) {
      case 'ok': {
        const days = getIntSetting(this.i.db, 'verification_valid_days', 90, 1, 3650);
        emitGuardianFeedback(this.i.db, g.id, 'guardian.verified', { at: this.i.now.toISOString(), valid_until: new Date(this.i.now.getTime() + days * 86_400_000).toISOString() }, this.i.now);
        this.replies.push(text(this.msg(), `Thank you, you're verified for ${days} days. ✅`));
        return this.next({ step: 'record', ...(this.stu?.want ? { want: this.stu.want } : {}) });
      }
      case 'wrong':
        return this.say(
          `That code isn't right. You have ${check.triesLeft} ${check.triesLeft === 1 ? 'try' : 'tries'} left.`,
          this.stu,
          'students:code-wrong',
        );
      case 'locked':
        return this.say(`Too many wrong tries, so that code is now locked. Please ask the school office for a new code on ${this.office()}.`, undefined, 'students:code-locked');
      default:
        return this.say(`That code has expired or was replaced. Please ask the school office for a new code on ${this.office()}.`, undefined, 'students:code-expired');
    }
  }

  private consent(yes: boolean): RouteOutput {
    const g = this.guardian();
    if (!g) return this.unregistered();
    if (!yes) return this.say('OK, no records will be shown. You can ask again any time.', undefined, 'students:consent-declined');
    recordConsent(this.i.db, g.id, 'granted', this.i.now);
    emitGuardianFeedback(this.i.db, g.id, 'consent.changed', { scope: 'student_services', status: 'granted', at: this.i.now.toISOString() }, this.i.now);
    logAccess(this.i.db, { guardianId: g.id, type: 'consent', outcome: 'consent_granted' }, this.i.now);
    return this.next({ step: 'record', ...(this.stu?.want ? { want: this.stu.want } : {}), ...(this.stu?.childId ? { childId: this.stu.childId } : {}) });
  }

  private withdraw(): RouteOutput {
    const g = this.guardian();
    if (g && hasConsent(this.i.db, g.id)) {
      recordConsent(this.i.db, g.id, 'withdrawn', this.i.now);
      emitGuardianFeedback(this.i.db, g.id, 'consent.changed', { scope: 'student_services', status: 'withdrawn', at: this.i.now.toISOString() }, this.i.now);
      logAccess(this.i.db, { guardianId: g.id, type: 'consent', outcome: 'consent_withdrawn' }, this.i.now);
    }
    return this.say(
      "Done: no student records will be shown on this number. If you change your mind, ask for your child's records again.",
      undefined,
      'students:consent-withdrawn',
    );
  }

  /** Works out what's still needed (consent, child, record type) and shows the record when ready. */
  private next(stu: Stu, forceChildList = false): RouteOutput {
    const { db, now } = this.i;
    const g = this.guardian();
    if (!g) return this.unregistered();
    if (g.status !== 'verified' || !isVerificationCurrent(db, g.id, now)) return this.start(stu.want);
    if (!hasConsent(db, g.id)) {
      return this.say(
        "Before I show records: they come from the school's system and are sent to you through WhatsApp. Only parents and guardians the school has registered can see them, and every look-up is recorded.\n\nReply *YES* to continue, or *NO*. You can stop any time by typing *stop records*.",
        { ...stu, step: 'consent' },
        'students:ask-consent',
      );
    }
    const children = childrenOf(db, g.id, this.i.mode);
    if (children.length === 0) {
      logAccess(db, { guardianId: g.id, type: 'access', outcome: 'no_permission' }, now);
      return this.say(`No learners are linked to your number yet. Please contact the school office on ${this.office()}.`, undefined, 'students:no-children');
    }
    const child = forceChildList ? undefined : children.find((c) => c.studentId === stu.childId) ?? (children.length === 1 ? children[0] : undefined);
    if (!child) {
      const list = children.map((c, n) => `${n + 1}. ${c.firstName} (${c.className})`).join('\n');
      return this.say(`Which child?\n\n${list}\n\nReply with the number.`, { step: 'child', ...(stu.want ? { want: stu.want } : {}), offered: children.map((c) => c.studentId) }, 'students:choose-child');
    }
    if (!stu.want) {
      return this.say(
        `What would you like to see for ${child.firstName}? Reply *results*, *fees* or *attendance*.`,
        { step: 'record', childId: child.studentId },
        'students:choose-record',
      );
    }
    return this.show(child, stu.want, children.length);
  }

  private show(child: Child, type: RecordType, childCount: number): RouteOutput {
    const { db, now } = this.i;
    const decision = canView(db, this.i.message.from, child.studentId, type, now, this.i.mode); // re-checked EVERY time
    const stay: Stu = { step: 'record', childId: child.studentId };
    const options = `Reply *results*, *fees* or *attendance*${childCount > 1 ? ', *other child*' : ''}, or *menu*.`;
    if (!decision.ok) {
      if (decision.reason === 'not_verified') return this.start(type);
      if (decision.reason === 'no_consent') return this.next({ step: 'consent', want: type, childId: child.studentId });
      if (decision.reason === 'unregistered') return this.unregistered();
      logAccess(db, { guardianId: decision.guardianId, studentId: child.studentId, type, outcome: 'no_permission' }, now);
      return this.say(
        `Your access doesn't include ${LABEL[type]} for ${child.firstName}. Please contact the school office on ${this.office()} if this is wrong.\n\n${options}`,
        stay,
        'students:no-permission',
      );
    }
    const body = recordText(db, child.studentId, type, now);
    logAccess(db, { guardianId: decision.guardianId, studentId: child.studentId, type, outcome: body ? 'shown' : 'not_published' }, now);
    const head = `${child.firstName} (${child.className})`;
    if (!body) return this.say(`${head}: no ${LABEL[type]} has been published yet.\n\n${options}`, stay, 'students:not-published');

    if (this.wantsDocument && type !== 'attendance') return this.document(child, type, stay, options);
    const receiptCount = type === 'fees' && this.i.documents ? receiptsData(db, child.studentId, now).length : 0;
    const pdfHint =
      !this.i.documents ? '' : type === 'results' ? '\n\nReply *pdf* to get the report card as a PDF.' : receiptCount ? '\n\nReply *receipts* to get your latest payment receipts as PDFs.' : '';
    return this.say(`${head}\n\n${body}${pdfHint}\n\n${options}`, stay, `students:shown-${type}`);
  }

  /** The PDF version, from the SAME published rows the access check just allowed. Drawn after the transaction. */
  private document(child: Child, type: 'results' | 'fees', stay: Stu, options: string): RouteOutput {
    const { db, now } = this.i;
    const to = this.i.message.from;
    if (type === 'results') {
      const data = reportCardData(db, child.studentId, now);
      if (!data) return this.say(`${child.firstName}: no results have been published yet.\n\n${options}`, stay, 'students:not-published');
      this.jobs.push({ to, kind: 'report', data });
      return this.say(`Here is ${child.firstName}'s report card for ${data.termLabel} as a PDF. 📄\n\n${options}`, stay, 'students:pdf-results');
    }
    const receipts = receiptsData(db, child.studentId, now);
    if (receipts.length === 0) return this.say(`There are no payment receipts for ${child.firstName} to send yet.\n\n${options}`, stay, 'students:no-receipts');
    for (const data of receipts) this.jobs.push({ to, kind: 'receipt', data });
    const which = receipts.length === 1 ? 'the latest payment receipt' : `the latest ${receipts.length} payment receipts`;
    return this.say(`Here ${receipts.length === 1 ? 'is' : 'are'} ${which} for ${child.firstName} as PDF${receipts.length === 1 ? '' : 's'}. 📄\n\n${options}`, stay, 'students:pdf-receipts');
  }

  // ───────── helpers ─────────

  private pickChild(typed: string): Child | undefined {
    const g = this.guardian();
    if (!g || !this.stu?.offered) return undefined;
    // Only learners offered in THIS list AND still linked to this guardian now.
    const children = childrenOf(this.i.db, g.id, this.i.mode).filter((c) => this.stu!.offered!.includes(c.studentId));
    const ordered = this.stu.offered.map((id) => children.find((c) => c.studentId === id)).filter((c): c is Child => !!c);
    if (/^[1-9]$/.test(typed)) return ordered[Number(typed) - 1];
    return ordered.find((c) => normalizeText(c.firstName) === typed);
  }

  private guardian(): Guardian | null {
    // A sender whose number WhatsApp didn't confirm is never matched to a guardian (no code
    // check, consent or records), even if the stand-in id happens to equal a registered number.
    if (this.i.message.senderUnconfirmed) return null;
    const g = findGuardian(this.i.db, this.i.message.from, this.i.mode);
    return g && g.status !== 'suspended' && g.status !== 'revoked' && !isGuardianHeld(this.i.db, g.id) ? g : null;
  }

  private unregistered(): RouteOutput {
    logAccess(this.i.db, { guardianId: null, type: 'access', outcome: 'unregistered' }, this.i.now);
    if (this.i.message.senderUnconfirmed) {
      return this.say(
        `I can't confirm your WhatsApp number on this service, so I can't show school records here. Please contact the school office on ${this.office()}.`,
        undefined,
        'students:sender-unconfirmed',
      );
    }
    return this.say(
      `This WhatsApp number isn't registered for student services. Please contact the school office on ${this.office()}.`,
      undefined,
      'students:unregistered',
    );
  }

  private office(): string {
    return this.i.content.profile.officePhone || 'the school office';
  }

  private msg() {
    return { to: this.i.message.from, isSample: this.i.content.isSample };
  }

  private say(body: string, stu: Stu | undefined, outcome: string): RouteOutput {
    this.replies.push(text(this.msg(), body));
    const state: SessionState = { v: 1, screen: 'students', options: [], misses: 0, greeted: true, ...(stu ? { stu } : {}) };
    return { replies: this.replies, state, trace: { screen: 'students', outcome }, ...(this.jobs.length ? { documents: this.jobs } : {}) };
  }
}
