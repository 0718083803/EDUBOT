import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

/**
 * Structured logging with sensitive-data redaction.
 *
 * Two layers of protection, both applied before anything reaches the output stream:
 *  1. Key-based: any field whose name is in SENSITIVE_KEYS (at any depth) is replaced.
 *  2. Pattern-based: phone numbers, bearer/Meta tokens and 6-8 digit codes inside
 *     ANY string (including the log message itself) are replaced.
 *
 * Rule for developers: never log message bodies, phone numbers, verification codes or
 * tokens on purpose. Redaction is the safety net, not the plan.
 */

export const REDACTED = '[REDACTED]';

const SENSITIVE_KEYS = new Set(
  [
    'phone', 'phonenumber', 'from', 'to', 'wa_id', 'waid', 'recipient', 'msisdn',
    'text', 'body', 'messagebody', 'content', 'caption',
    'code', 'verificationcode', 'otp', 'pin',
    'token', 'accesstoken', 'access_token', 'authorization', 'cookie', 'set-cookie',
    'password', 'passwordhash', 'password_hash', 'secret', 'appsecret', 'app_secret', 'verifytoken',
    'guardianname', 'studentname',
  ].map((k) => k.toLowerCase()),
);

const PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi, // HTTP bearer tokens
  /\bEAA[A-Za-z0-9]{20,}\b/g, // Meta access tokens
  /\+\d[\d\s-]{6,16}\d/g, // international phone numbers (+263 77 000 0001)
  /\b\d{9,15}\b/g, // bare phone numbers / wa_ids (263770000001)
  /\b\d{6,8}\b/g, // verification codes / long numeric ids
];

export function scrubString(value: string): string {
  let out = value;
  for (const re of PATTERNS) out = out.replace(re, REDACTED);
  return out;
}

export function scrub(value: unknown, depth = 0): unknown {
  if (depth > 8) return REDACTED; // don't walk absurdly deep / cyclic structures
  if (typeof value === 'string') return scrubString(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (value instanceof Error) {
    return { type: value.name, message: scrubString(value.message), stack: value.stack ? scrubString(value.stack) : undefined };
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? REDACTED : scrub(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Error summary WITHOUT the error message, for code paths that handle user content
 * (incoming messages, provider calls). Provider/library errors can echo message text,
 * which pattern-redaction cannot recognise, so the message is dropped entirely.
 */
export function safeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { type: typeof err };
  const e = err as Error & { code?: unknown; status?: unknown };
  const frames = (e.stack ?? '')
    .split('\n')
    .slice(1) // first line repeats the message
    .map((l) => l.trim())
    .filter((l) => l.startsWith('at '))
    .slice(0, 8);
  return {
    type: e.name,
    // 'errorCode', not 'code': the scrubber hides any 'code' field (verification codes).
    ...(typeof e.code === 'string' || typeof e.code === 'number' ? { errorCode: scrubString(String(e.code)) } : {}),
    ...(typeof e.status === 'number' ? { status: e.status } : {}),
    frames,
  };
}

export function createLogger(level: LoggerOptions['level'] = 'info', destination?: DestinationStream): Logger {
  const options: LoggerOptions = {
    level,
    base: { service: 'edubot' },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
      // Every object merged into a log line passes through the scrubber.
      log: (obj) => scrub(obj) as Record<string, unknown>,
    },
    serializers: {
      err: (e: unknown) => scrub(e),
      error: (e: unknown) => scrub(e),
    },
    hooks: {
      // Scrub the free-text message argument(s) too.
      logMethod(args, method) {
        const cleaned = args.map((a) => (typeof a === 'string' ? scrubString(a) : a));
        return method.apply(this, cleaned as Parameters<typeof method>);
      },
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
