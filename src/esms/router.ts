import express, { Router, type Request, type Response } from 'express';
import type { Logger } from 'pino';
import type { AppConfig } from '../config.js';
import type { DB } from '../db/index.js';
import { issueCode } from '../students/verification.js';
import { isGuardianHeld } from '../students/access.js';
import { applyEvents, GLOBAL_SUBJECT, lastSequence } from './apply.js';
import { FailureLimiter, KeyRateLimiter, sha256hex, verifySignedRequest } from './auth.js';
import { EsmsError } from './errors.js';
import { readFeedback } from './feedback.js';
import { lookup, remember } from './idempotency.js';
import { batchSchema, codeRequestSchema, guardianRef, snapshotSchema, toDetails } from './schemas.js';
import { receiveSnapshotPart } from './snapshot.js';

/**
 * ESMS → EDUBOT integration API (docs/esms-contract.md, docs/esms-openapi.yaml), mounted at
 * /integrations/esms/v1. Every request: switched on → HTTPS (production) → signature and
 * fresh timestamp → rate limit → idempotency → validation → applied in ONE transaction.
 * Logs carry the endpoint and outcome only: never headers, bodies, phones, names, records or codes.
 */
export const ESMS_BASE = '/integrations/esms/v1';

export interface EsmsRouterDeps {
  db: DB;
  config: AppConfig;
  logger: Logger;
  clock?: () => Date;
}

export const realDataAllowed = (config: AppConfig) => Boolean(config.STUDENT_DATA_APPROVAL_REF && config.SECURITY_REVIEW_REF);

const INVALID = 'One or more events are invalid; nothing was applied.';

export function esmsRouter(deps: EsmsRouterDeps): Router {
  const { db, config, logger } = deps;
  const now = () => (deps.clock ?? (() => new Date()))();
  const limiter = new KeyRateLimiter(60);
  const failures = new FailureLimiter(20);
  const router = Router();
  router.use(ESMS_BASE, express.raw({ type: () => true, limit: '256kb' }));

  type Handler = (ctx: { req: Request; res: Response; body: Buffer; bodySha: string; key: string; at: Date }) => void;
  const endpoint = (name: string, handler: Handler) => (req: Request, res: Response) => {
    try {
      if (!config.ESMS_INTEGRATION_ENABLED) throw new EsmsError(503, 'integration_disabled', 'The ESMS integration is switched off.');
      const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
      if (config.NODE_ENV === 'production' && !req.secure && proto !== 'https') throw new EsmsError(403, 'https_required', 'HTTPS is required.');
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const at = now();
      const header = (n: string) => (typeof req.headers[n] === 'string' ? (req.headers[n] as string) : undefined);
      const address = req.ip ?? 'unknown';
      let verified: ReturnType<typeof verifySignedRequest>;
      try {
        verified = verifySignedRequest(
        config.ESMS_KEYS,
          { keyId: header('x-esms-key-id'), timestamp: header('x-esms-timestamp'), idempotencyKey: header('idempotency-key'), signature: header('x-esms-signature') },
          req.method,
          req.originalUrl,
          body,
          at,
        );
      } catch (err) {
        // Too many failed signatures from one address: answer 429 and stop logging each one.
        if (err instanceof EsmsError && err.status === 401 && failures.record(address, at.getTime())) {
          res.status(429).setHeader('Retry-After', '60').json(new EsmsError(429, 'rate_limited', 'Too many requests.').body());
          return;
        }
        throw err;
      }
      const { keyId, idempotencyKey } = verified;
      const wait = limiter.check(keyId, at.getTime());
      if (wait) {
        res.setHeader('Retry-After', String(wait));
        throw new EsmsError(429, 'rate_limited', 'Too many requests.');
      }
      handler({ req, res, body, bodySha: sha256hex(body), key: idempotencyKey, at });
    } catch (err) {
      if (!(err instanceof EsmsError)) throw err;
      logger.warn({ esms: name, status: err.status, reason: err.code }, 'esms request refused');
      res.status(err.status).json(err.body());
    }
  };

  const parse = (body: Buffer): unknown => {
    try {
      return JSON.parse(body.toString('utf8'));
    } catch {
      throw new EsmsError(400, 'malformed_json', 'The body is not valid JSON.');
    }
  };

  /** Replays an accepted request, or runs it and remembers the answer in the same transaction. */
  const once = (key: string, name: string, bodySha: string, at: Date, run: () => unknown): unknown => {
    const prior = lookup(db, key, name, bodySha);
    if (prior.kind === 'replay') return prior.response;
    if (prior.kind === 'code_replay') throw new EsmsError(409, 'idempotency_conflict', 'This code request was already handled. Ask for a new code.');
    return db.transaction(() => {
      const response = run();
      remember(db, key, name, bodySha, response, at);
      return response;
    })();
  };

  router.post(
    `${ESMS_BASE}/events`,
    endpoint('events', ({ res, body, bodySha, key, at }) => {
      const response = once(key, 'events', bodySha, at, () => {
        const parsed = batchSchema.safeParse(parse(body));
        if (!parsed.success) throw new EsmsError(422, 'invalid_event', INVALID, toDetails(parsed.error));
        if (!realDataAllowed(config)) {
          const real = parsed.data.events.findIndex((e) => (e.type === 'guardian.upsert' || e.type === 'learner.upsert') && !e.data.is_demo);
          if (real >= 0) {
            throw new EsmsError(403, 'real_data_not_permitted', 'Real (non-demo) people are not accepted until the real-data gate is open; nothing was applied.', [
              { index: real, field: 'data.is_demo', problem: 'real_data_not_permitted' },
            ]);
          }
        }
        const r = applyEvents(db, parsed.data.events, at);
        return { batch_id: parsed.data.batch_id, applied: r.applied, superseded: r.superseded, last_sequence: lastSequence(db, GLOBAL_SUBJECT) };
      }) as { applied: number; superseded: number[] };
      logger.info({ esms: 'events', applied: response.applied, superseded: response.superseded.length }, 'esms events applied');
      res.json(response);
    }),
  );

  router.post(
    `${ESMS_BASE}/snapshots`,
    endpoint('snapshots', ({ res, body, bodySha, key, at }) => {
      const response = once(key, 'snapshots', bodySha, at, () => {
        const parsed = snapshotSchema.safeParse(parse(body));
        if (!parsed.success) throw new EsmsError(422, 'invalid_snapshot', 'The snapshot is invalid; nothing was applied.', toDetails(parsed.error));
        return receiveSnapshotPart(db, parsed.data, at);
      }) as { complete: boolean; counts?: Record<string, number>; unknown?: unknown[] };
      logger.info({ esms: 'snapshot', complete: response.complete, ...(response.counts ?? {}), unknown: response.unknown?.length ?? 0 }, 'esms snapshot part');
      res.json(response);
    }),
  );

  router.post(
    `${ESMS_BASE}/guardians/:ref/codes`,
    endpoint('codes', ({ req, res, body, bodySha, key, at }) => {
      const ref = guardianRef.safeParse(req.params.ref);
      if (!ref.success) throw new EsmsError(422, 'invalid_event', 'Invalid guardian reference.', [{ field: 'guardian_ref', problem: 'invalid' }]);
      const prior = lookup(db, key, 'codes', bodySha);
      if (prior.kind !== 'new') throw new EsmsError(409, 'idempotency_conflict', 'This code request was already handled. Ask for a new code.');
      const parsed = codeRequestSchema.safeParse(parse(body));
      if (!parsed.success) throw new EsmsError(422, 'invalid_event', 'The request is invalid.', toDetails(parsed.error));
      const issued = db.transaction(() => {
        const g = db.prepare("SELECT id, status FROM guardians WHERE external_ref = ? AND source = 'esms'").get(ref.data) as { id: number; status: string } | undefined;
        if (!g) throw new EsmsError(409, 'not_eligible', 'No such guardian has been received from ESMS.');
        if (g.status === 'suspended' || g.status === 'revoked') throw new EsmsError(409, 'not_eligible', `The guardian is ${g.status}.`);
        if (isGuardianHeld(db, g.id)) throw new EsmsError(409, 'not_eligible', 'The guardian is on hold in EDUBOT; school staff must lift the hold first.');
        const linked = db
          .prepare(
            `SELECT 1 FROM guardian_permissions p JOIN students s ON s.id = p.student_id
              WHERE p.guardian_id = ? AND p.active = 1 AND s.status = 'active' AND (p.can_view_results = 1 OR p.can_view_fees = 1 OR p.can_view_attendance = 1) LIMIT 1`,
          )
          .get(g.id);
        if (!linked) throw new EsmsError(409, 'not_eligible', 'The guardian has no active learner link with any permission switched on.');
        const code = issueCode(db, config.PHONE_HASH_SECRET, g.id, at);
        db.prepare("INSERT INTO audit_log (action, target_type, target_id, details_json, created_at) VALUES ('code.issue', 'guardian', ?, ?, ?)").run(
          String(g.id),
          JSON.stringify({ by: parsed.data.issued_by, via: 'esms' }),
          at.toISOString(),
        );
        remember(db, key, 'codes', bodySha, null, at); // the code itself is never stored
        const expires = db.prepare('SELECT expires_at FROM guardian_verifications WHERE guardian_id = ? ORDER BY id DESC LIMIT 1').get(g.id) as { expires_at: string };
        return { code, expires_at: expires.expires_at };
      })();
      logger.info({ esms: 'codes' }, 'esms code issued');
      res.setHeader('Cache-Control', 'no-store');
      res.json(issued);
    }),
  );

  router.get(
    `${ESMS_BASE}/feedback`,
    endpoint('feedback', ({ req, res }) => {
      const raw = typeof req.query.after === 'string' ? req.query.after : '0';
      if (!/^\d{1,15}$/.test(raw)) throw new EsmsError(422, 'invalid_event', 'after must be a whole number.', [{ field: 'after', problem: 'invalid' }]);
      res.json(readFeedback(db, Number(raw)));
    }),
  );

  router.get(
    `${ESMS_BASE}/status`,
    endpoint('status', ({ res, at }) => {
      const done = db.prepare('SELECT snapshot_id, completed_at, switched_off FROM esms_snapshots ORDER BY completed_at DESC LIMIT 1').get() as
        | { snapshot_id: string; completed_at: string; switched_off: number }
        | undefined;
      const pending = db.prepare('SELECT snapshot_id, MAX(received_at) AS at FROM esms_snapshot_parts GROUP BY snapshot_id ORDER BY at DESC LIMIT 1').get() as
        | { snapshot_id: string; at: string }
        | undefined;
      const last =
        pending && (!done || pending.at > done.completed_at)
          ? { id: pending.snapshot_id, complete: false }
          : done
            ? { id: done.snapshot_id, completed_at: done.completed_at, complete: true, switched_off: done.switched_off }
            : null;
      const epoch = (db.prepare("SELECT value FROM esms_meta WHERE key = 'data_epoch'").get() as { value: string }).value;
      res.json({
        enabled: true,
        real_data_allowed: realDataAllowed(config),
        data_epoch: epoch,
        last_sequence: lastSequence(db, GLOBAL_SUBJECT),
        server_time: at.toISOString(),
        last_snapshot: last,
      });
    }),
  );

  return router;
}
