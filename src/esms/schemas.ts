import { z } from 'zod';

/** Event and request shapes, exactly as docs/esms-contract.md §5, §7, §12 and esms-openapi.yaml. */
const ref = (prefix: string) => z.string().regex(new RegExp(`^${prefix}:[1-9]\\d{0,9}$`));
export const guardianRef = ref('g');
export const learnerRef = ref('s');
const campusRef = ref('c');
const termRef = ref('t');
export const userRef = ref('u');
const periodRef = z.string().regex(/^p:[A-Za-z0-9 _-]{1,40}$/);
const timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/).refine((s) => Number.isFinite(Date.parse(s)), 'invalid time');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => Number.isFinite(Date.parse(`${s}T00:00:00Z`)), 'invalid date');
// eslint-disable-next-line no-control-regex
const shortText = z.string().trim().min(1).max(40).regex(/^[^\u0000-\u001F\u007F]+$/);
const sortKey = z.string().regex(/^\d{4}-[0-9A-Za-z]{1,10}$/);
const amount = z.number().int().min(0).max(100_000_000);
// eslint-disable-next-line no-control-regex
const remarkText = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001F\u007F]+$/);
const oneDecimal = (min: number, max: number) =>
  z.number().min(min).max(max).refine((n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-9, 'at most 1 decimal place');
const receiptNumber = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/);
const balance = z.number().int().min(-100_000_000).max(100_000_000);

export const permissionsSchema = z.strictObject({ results: z.boolean(), fees: z.boolean(), attendance: z.boolean() });
export const linkSchema = z.strictObject({
  guardian_ref: guardianRef,
  learner_ref: learnerRef,
  relationship: z.enum(['mother', 'father', 'guardian', 'sponsor', 'other']),
  permissions: permissionsSchema,
});
const termSchema = z.strictObject({ ref: termRef, label: shortText, sort_key: sortKey });
const periodSchema = z.strictObject({ ref: periodRef, label: shortText, sort_key: sortKey });

const event = <T extends string, D extends z.ZodType>(type: T, data: D) =>
  z.strictObject({ sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), type: z.literal(type), occurred_at: timestamp, data });

export const eventSchema = z.discriminatedUnion('type', [
  event(
    'guardian.upsert',
    z.strictObject({
      guardian_ref: guardianRef,
      // +999 is never a real number (EDUBOT uses it for removed guardians; audit A5).
      phone_e164: z.string().regex(/^\+(?!999)[1-9]\d{7,14}$/),
      status: z.enum(['active', 'suspended', 'revoked']),
      contact_consent: z.strictObject({
        status: z.enum(['granted', 'withdrawn', 'none']),
        source: z.enum(['paper_form', 'verbal', 'other']).optional(),
        recorded_at: timestamp.optional(),
        recorded_by: userRef.optional(),
      }),
      is_demo: z.boolean(),
    }),
  ),
  event('guardian.remove', z.strictObject({ guardian_ref: guardianRef })),
  event(
    'learner.upsert',
    z.strictObject({
      learner_ref: learnerRef,
      first_name: shortText,
      last_name: shortText.optional(), // v1.3: only for the full name on PDF report cards
      class_name: shortText,
      campus_ref: campusRef,
      status: z.enum(['active', 'pending', 'withdrawn']),
      is_demo: z.boolean(),
    }),
  ),
  event('learner.remove', z.strictObject({ learner_ref: learnerRef })),
  event('link.upsert', linkSchema),
  event('link.remove', z.strictObject({ guardian_ref: guardianRef, learner_ref: learnerRef })),
  event(
    'results.release',
    z.strictObject({
      learner_ref: learnerRef,
      term: termSchema,
      subjects: z
        .array(
          z.strictObject({
            subject: shortText,
            percentage: z.number().min(0).max(100).refine((n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-9, 'at most 1 decimal place'),
            grade: z.string().trim().min(1).max(4).nullable(),
            // v1.3: generated in ESMS from the school's report rules
            mark: oneDecimal(0, 10_000).optional(),
            out_of: oneDecimal(0.1, 10_000).optional(),
            remark: remarkText(80).nullable().optional(),
          })
          .refine((x) => (x.mark === undefined) === (x.out_of === undefined), { message: 'mark and out_of go together', path: ['out_of'] })
          .refine((x) => x.mark === undefined || x.out_of === undefined || x.mark <= x.out_of, { message: 'mark must not exceed out_of', path: ['mark'] }),
        )
        .min(1)
        .max(30)
        .refine((s) => new Set(s.map((x) => x.subject.toLowerCase())).size === s.length, 'subjects must be unique'),
      released_at: timestamp,
      released_by: userRef,
      report: z
        .strictObject({
          title: shortText,
          average: oneDecimal(0, 100),
          subjects_passed: z.number().int().min(0).max(30),
          subjects_total: z.number().int().min(1).max(30),
          class_teacher_remark: remarkText(400).nullable(), // from the school's comment bank; "{name}" is filled in here
          principal_remark: remarkText(200).nullable(),
        })
        .refine((r) => r.subjects_passed <= r.subjects_total, { message: 'subjects_passed must not exceed subjects_total', path: ['subjects_passed'] })
        .optional(),
    }),
  ),
  event('results.withdraw', z.strictObject({ learner_ref: learnerRef, term_ref: termRef })),
  event(
    'fees.summary',
    z.strictObject({
      learner_ref: learnerRef,
      period: periodSchema,
      currency: z.string().regex(/^[A-Z]{3}$/),
      billed_minor: amount,
      paid_minor: amount,
      balance_minor: balance,
      as_of: timestamp,
    }),
  ),
  event('fees.withdraw', z.strictObject({ learner_ref: learnerRef, period_ref: periodRef })),
  event('attendance.day', z.strictObject({ learner_ref: learnerRef, date, status: z.enum(['present', 'absent', 'late', 'excused']) })),
  event('attendance.withdraw', z.strictObject({ learner_ref: learnerRef, date })),
  event(
    'receipt.issued',
    z.strictObject({
      learner_ref: learnerRef,
      receipt_number: receiptNumber,
      issued_at: timestamp,
      period: periodSchema,
      currency: z.string().regex(/^[A-Z]{3}$/),
      amount_minor: z.number().int().min(1).max(100_000_000),
      balance_after_minor: amount,
      payment_method: z.enum(['cash', 'bank_transfer', 'card', 'mobile_money', 'other']),
      payment_reference: shortText.optional(),
      items: z
        .array(z.strictObject({ period_label: shortText, fee_category: shortText, amount_minor: z.number().int().min(1).max(100_000_000) }))
        .min(1)
        .max(20),
    }),
  ),
  event('receipt.withdraw', z.strictObject({ learner_ref: learnerRef, receipt_number: receiptNumber })),
]);
export type EsmsEvent = z.infer<typeof eventSchema>;

export const batchSchema = z
  .strictObject({ batch_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), events: z.array(eventSchema).min(1).max(100) })
  .superRefine((b, ctx) => {
    for (let i = 1; i < b.events.length; i++) {
      if (b.events[i]!.sequence <= b.events[i - 1]!.sequence) {
        ctx.addIssue({ code: 'custom', path: ['events', i, 'sequence'], message: 'sequence_not_increasing' });
      }
    }
  });

export const snapshotSchema = z
  .strictObject({
    snapshot_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    part: z.number().int().min(1),
    parts: z.number().int().min(1).max(1000),
    as_of_sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    links: z.array(linkSchema).max(1000),
  })
  .refine((s) => s.part <= s.parts, { path: ['part'], message: 'part must not exceed parts' });

export const codeRequestSchema = z.strictObject({ issued_by: userRef });

/** Zod issues → contract error details (index of the event, field path, problem). Never values. */
export function toDetails(error: z.ZodError): Array<{ index?: number; field: string; problem: string }> {
  return error.issues.slice(0, 100).map((i) => {
    const path = [...i.path];
    let index: number | undefined;
    if (path[0] === 'events' && typeof path[1] === 'number') {
      index = path[1];
      path.splice(0, 2);
    } else if (path[0] === 'links' && typeof path[1] === 'number') {
      index = path[1];
      path.splice(0, 2);
    }
    const problem = i.code === 'unrecognized_keys' ? 'unknown_field' : i.code === 'invalid_type' && /received undefined/.test(i.message) ? 'required' : i.message.slice(0, 120);
    return { ...(index !== undefined ? { index } : {}), field: path.join('.').slice(0, 120) || '(body)', problem };
  });
}
