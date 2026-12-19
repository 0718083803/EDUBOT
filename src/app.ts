import express, { type Express } from 'express';
import { realDataAllowed } from './config.js';
import helmet from 'helmet';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from 'pino';
import type { PipelineDeps } from './bot/pipeline.js';
import { RateLimiter } from './bot/rateLimit.js';
import { Teaching } from './bot/teaching.js';
import { StudentServices } from './students/service.js';
import { esmsRouter } from './esms/router.js';
import type { AppConfig } from './config.js';
import type { DB } from './db/index.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { healthRouter } from './routes/health.js';
import { privacyRouter } from './routes/privacy.js';
import { simulatorRouter } from './routes/simulator.js';
import { webhookRouter } from './routes/webhook.js';
import type { WhatsAppProvider } from './whatsapp/provider.js';
import { SimulatorProvider } from './whatsapp/simulator.js';

export interface AppDeps {
  config: AppConfig;
  db: DB;
  provider: WhatsAppProvider;
  logger: Logger;
  /** Share one pipeline (and rate limiter) with the linked-WhatsApp listener. */
  pipeline?: PipelineDeps;
}

/** The dependencies every incoming message is processed with (webhook, simulator and linked WhatsApp). */
export function buildPipelineDeps({ config, db, provider, logger }: AppDeps): PipelineDeps {
  return {
    db,
    provider,
    logger,
    schoolName: config.SCHOOL_NAME,
    phoneHashSecret: config.PHONE_HASH_SECRET,
    retentionDays: config.MESSAGE_LOG_RETENTION_DAYS,
    limiter: new RateLimiter(config.RATE_LIMIT_PER_MINUTE),
    ...(config.STUDENT_SERVICES_ENABLED ? { students: new StudentServices(config.PHONE_HASH_SECRET, { realDataAllowed: realDataAllowed(config) }) } : {}),
    ...(config.TEACHING_ENABLED && (config.TESTER_NUMBERS === 'all' || config.TESTER_NUMBERS.size > 0)
      ? { teaching: new Teaching(config.TESTER_NUMBERS, config.PHONE_HASH_SECRET) }
      : {}),
  };
}

export const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

/**
 * Builds the Express app from injected dependencies. Does NOT listen on a port,
 * so tests can drive it with Supertest against an in-memory database.
 */
export function createApp(deps: AppDeps): Express {
  const { config, db, provider, logger } = deps;
  const pipeline = deps.pipeline ?? buildPipelineDeps(deps);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(helmet());

  app.use(healthRouter(db, provider));
  app.use(privacyRouter(db, { schoolName: config.SCHOOL_NAME, retentionDays: config.MESSAGE_LOG_RETENTION_DAYS, studentServices: config.STUDENT_SERVICES_ENABLED }));

  // ESMS integration reads its own RAW body (signed bytes). Answers 503 unless switched on.
  app.use(esmsRouter({ db, config, logger }));

  // Webhook reads its own RAW body — mount before any JSON body parser.
  app.use(webhookRouter(pipeline));

  if (provider instanceof SimulatorProvider) {
    app.use(simulatorRouter({ ...pipeline, provider }));
    app.use(express.static(PUBLIC_DIR, { index: false }));
    app.get('/', (_req, res) => res.redirect('/simulator.html'));
  }

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
