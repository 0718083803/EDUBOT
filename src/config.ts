import { z } from 'zod';

/**
 * Environment configuration, validated once at startup.
 * loadConfig() is pure (takes an env object) so tests can build configs freely.
 */
const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

export const configSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    DATABASE_PATH: z.string().min(1).default('./data/edubot.db'),

    SCHOOL_NAME: z.string().min(1).default('EduVest'),

    MESSAGE_LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    PHONE_HASH_SECRET: z.string().min(16).default('dev-only-change-me-please'),

    WHATSAPP_PROVIDER: z.enum(['simulator', 'meta', 'linked']).default('simulator'),
    /** linked provider only: folder holding the WhatsApp login keys (keep private, never commit). */
    WA_AUTH_DIR: z.string().min(1).default('data/wa-auth'),

    META_ACCESS_TOKEN: optionalString,
    META_PHONE_NUMBER_ID: optionalString,
    META_APP_SECRET: optionalString,
    META_VERIFY_TOKEN: optionalString,
    META_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v25.0'),

    /** Messages one phone may send per minute before EDUBOT stops replying for a while. */
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(20),
    /** Load this content file into the database at startup (production deploys). */
    LOAD_CONTENT_ON_START: z
      .preprocess(emptyToUndefined, z.enum(['true', 'false']).optional())
      .transform((v) => v === 'true'),
    CONTENT_FILE: z.string().min(1).default('data/content/school-content.json'),

    /** Phase 3 student services. Off unless switched on; see superRefine for the safety checks. */
    STUDENT_SERVICES_ENABLED: z
      .preprocess(emptyToUndefined, z.enum(['true', 'false']).optional())
      .transform((v) => v === 'true'),
    /** Production only: reference of the school's written approval to use real student data. */
    STUDENT_DATA_APPROVAL_REF: optionalString,
    /** Reference of the completed Phase 6 security review. With the approval above, opens the real-data gate. */
    SECURITY_REVIEW_REF: optionalString,
    /**
     * Reference of the school's go-ahead for a DEMO-ONLY trial (docs/demo-trial-plan.md). Lets student
     * services run in production without the real-data approval, but only for people marked demo.
     */
    DEMO_TRIAL_REF: optionalString,

    /** ESMS integration (docs/esms-contract.md). Off unless switched on. */
    ESMS_INTEGRATION_ENABLED: z
      .preprocess(emptyToUndefined, z.enum(['true', 'false']).optional())
      .transform((v) => v === 'true'),
    /** Shared signing secrets: "k1:<base64>[,k2:<base64>]", at most two, each at least 32 bytes. */
    ESMS_KEYS: z
      .preprocess(emptyToUndefined, z.string().optional())
      .transform((v, ctx) => {
        const keys = new Map<string, Buffer>();
        if (!v) return keys;
        for (const item of v.split(',').map((s) => s.trim()).filter(Boolean)) {
          const m = /^([a-z0-9]{1,16}):([A-Za-z0-9+/]+={0,2})$/.exec(item);
          const secret = m ? Buffer.from(m[2]!, 'base64') : undefined;
          if (!m || !secret || secret.length < 32 || keys.has(m[1]!)) {
            ctx.addIssue({ code: 'custom', message: 'each key must be "<id>:<base64 of at least 32 bytes>", ids unique' });
            return z.NEVER;
          }
          keys.set(m[1]!, secret);
        }
        if (keys.size > 2) {
          ctx.addIssue({ code: 'custom', message: 'at most two keys may be active (for rotation)' });
          return z.NEVER;
        }
        return keys;
      }),

    /** Tester teaching: listed testers can suggest answers with "teach: ...". On until switched off. */
    TEACHING_ENABLED: z
      .preprocess(emptyToUndefined, z.enum(['true', 'false']).optional())
      .transform((v) => v === 'true'),
    /**
     * Tester numbers, comma-separated, international format, each with an optional name:
     * "+263771234567=Tendai, +263772345678". Only the NAME is saved with a suggestion.
     * "all" = everyone who messages the bot may suggest (testing period only).
     */
    TESTER_NUMBERS: z
      .preprocess(emptyToUndefined, z.string().optional())
      .transform((v, ctx) => {
        const testers = new Map<string, string>();
        if (v?.trim().toLowerCase() === 'all') return 'all' as const;
        for (const [i, entry] of (v ?? '').split(',').map((e) => e.trim()).filter(Boolean).entries()) {
          const [rawNumber = '', rawName = ''] = entry.split('=').map((x) => x.trim());
          const digits = rawNumber.replace(/[\s()-]/g, '').replace(/^\+/, '');
          const number = `+${digits}`;
          if (!/^\+[1-9]\d{7,14}$/.test(number)) {
            // Says WHICH entry is wrong, never echoes the number itself.
            ctx.addIssue({ code: 'custom', message: `entry ${i + 1} is not a phone number in international format (e.g. +263771234567)` });
            continue;
          }
          const name = rawName.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 30) || `Tester ${i + 1}`;
          testers.set(number, name);
        }
        return testers;
      }),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === 'production' && cfg.PHONE_HASH_SECRET === 'dev-only-change-me-please') {
      ctx.addIssue({
        code: 'custom',
        path: ['PHONE_HASH_SECRET'],
        message: 'PHONE_HASH_SECRET must be changed from the development default in production',
      });
    }
    if (cfg.NODE_ENV === 'production' && cfg.WHATSAPP_PROVIDER === 'meta') {
      for (const key of ['META_ACCESS_TOKEN', 'META_PHONE_NUMBER_ID', 'META_APP_SECRET', 'META_VERIFY_TOKEN'] as const) {
        if (!cfg[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'is required in production' });
      }
      if (cfg.META_VERIFY_TOKEN && cfg.META_VERIFY_TOKEN.length < 16) {
        ctx.addIssue({ code: 'custom', path: ['META_VERIFY_TOKEN'], message: 'must be at least 16 characters in production' });
      }
      if (cfg.META_PHONE_NUMBER_ID && !/^\d{5,30}$/.test(cfg.META_PHONE_NUMBER_ID)) {
        ctx.addIssue({ code: 'custom', path: ['META_PHONE_NUMBER_ID'], message: 'must be the numeric Phone Number ID from Meta (not the phone number)' });
      }
    }
    // Linked (PC) mode can't always see the sender's real number. Student services and ESMS run on it
    // ONLY for a demo-only trial: DEMO_TRIAL_REF set and the real-data gate closed (made-up people only).
    const linkedTrial = cfg.WHATSAPP_PROVIDER === 'linked' && Boolean(cfg.DEMO_TRIAL_REF) && !realDataAllowed(cfg);
    if (cfg.STUDENT_SERVICES_ENABLED && cfg.WHATSAPP_PROVIDER === 'linked' && !linkedTrial) {
      ctx.addIssue({
        code: 'custom',
        path: ['STUDENT_SERVICES_ENABLED'],
        message: 'student services can run on the linked WhatsApp mode only for a demo-only trial (DEMO_TRIAL_REF set, real-data references NOT set)',
      });
    }
    if (cfg.ESMS_INTEGRATION_ENABLED && cfg.WHATSAPP_PROVIDER === 'linked' && !linkedTrial) {
      ctx.addIssue({ code: 'custom', path: ['ESMS_INTEGRATION_ENABLED'], message: 'the ESMS integration can run on the linked WhatsApp mode only for a demo-only trial' });
    }
    if (cfg.ESMS_INTEGRATION_ENABLED && cfg.ESMS_KEYS.size === 0) {
      ctx.addIssue({ code: 'custom', path: ['ESMS_KEYS'], message: 'required when ESMS_INTEGRATION_ENABLED=true' });
    }
    if (cfg.ESMS_INTEGRATION_ENABLED && !cfg.STUDENT_SERVICES_ENABLED) {
      ctx.addIssue({ code: 'custom', path: ['ESMS_INTEGRATION_ENABLED'], message: 'needs STUDENT_SERVICES_ENABLED=true' });
    }
    if (cfg.STUDENT_SERVICES_ENABLED && cfg.NODE_ENV === 'production' && !cfg.STUDENT_DATA_APPROVAL_REF && !cfg.DEMO_TRIAL_REF) {
      ctx.addIssue({
        code: 'custom',
        path: ['STUDENT_DATA_APPROVAL_REF'],
        message: 'required in production: the school\'s written approval to use real student data (or DEMO_TRIAL_REF for a demo-only trial)',
      });
    }
    if (cfg.NODE_ENV === 'production' && cfg.WHATSAPP_PROVIDER === 'simulator') {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_PROVIDER'],
        message: 'The simulator provider must not be used in production',
      });
    }
  });

export type AppConfig = z.infer<typeof configSchema>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    // Report field names and reasons only — never echo the values (they may be secrets).
    throw new ConfigError(result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return result.data;
}

/** Real learners and guardians may be shown only with BOTH the school's approval and the security review. */
export function realDataAllowed(cfg: Pick<AppConfig, 'STUDENT_DATA_APPROVAL_REF' | 'SECURITY_REVIEW_REF'>): boolean {
  return Boolean(cfg.STUDENT_DATA_APPROVAL_REF && cfg.SECURITY_REVIEW_REF);
}

/** True when every Meta Cloud API credential is present. */
export function isMetaConfigured(cfg: AppConfig): boolean {
  return Boolean(cfg.META_ACCESS_TOKEN && cfg.META_PHONE_NUMBER_ID && cfg.META_APP_SECRET && cfg.META_VERIFY_TOKEN);
}
