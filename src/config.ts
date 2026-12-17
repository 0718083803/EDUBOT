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

    WHATSAPP_PROVIDER: z.enum(['simulator', 'meta']).default('simulator'),

    META_ACCESS_TOKEN: optionalString,
    META_PHONE_NUMBER_ID: optionalString,
    META_APP_SECRET: optionalString,
    META_VERIFY_TOKEN: optionalString,
    META_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v21.0'),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === 'production' && cfg.PHONE_HASH_SECRET === 'dev-only-change-me-please') {
      ctx.addIssue({
        code: 'custom',
        path: ['PHONE_HASH_SECRET'],
        message: 'PHONE_HASH_SECRET must be changed from the development default in production',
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

/** True when every Meta Cloud API credential is present. */
export function isMetaConfigured(cfg: AppConfig): boolean {
  return Boolean(cfg.META_ACCESS_TOKEN && cfg.META_PHONE_NUMBER_ID && cfg.META_APP_SECRET && cfg.META_VERIFY_TOKEN);
}
