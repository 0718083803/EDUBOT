import dotenv from 'dotenv';
import { buildPipelineDeps, createApp } from './app.js';
import { handleIncoming } from './bot/pipeline.js';
import { safeError } from './logger.js';
import { LinkedDeviceProvider } from './whatsapp/linked.js';
import { resolve } from 'node:path';
import { ConfigError, isMetaConfigured, loadConfig, realDataAllowed } from './config.js';
import { applyContent, readContentFile } from './content/load.js';
import { openDatabase } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { purgeExpiredData } from './db/retention.js';
import { createLogger } from './logger.js';
import { createProvider } from './whatsapp/index.js';
import { AppError } from './errors.js';

dotenv.config({ quiet: true });

let config;
try {
  config = loadConfig();
} catch (err) {
  // Config errors list field names only, never values.
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}

const logger = createLogger(config.LOG_LEVEL);
const db = openDatabase(config.DATABASE_PATH);

const migrations = runMigrations(db);
logger.info({ applied: migrations.applied, upToDate: migrations.skipped.length }, 'database migrations checked');

// Production deploys load the school content file on every start (idempotent: unchanged
// content changes nothing). A broken file stops the start-up, so a bad edit can't go live.
if (config.LOAD_CONTENT_ON_START) {
  const file = resolve(config.CONTENT_FILE);
  try {
    const content = readContentFile(file);
    if (content.sample && config.NODE_ENV === 'production') {
      throw new Error('this is SAMPLE content ("sample": true); production only accepts the official school content');
    }
    const result = applyContent(db, content);
    logger.info(
      { faqs: result.faqs, topics: result.categories, settingsChanged: result.settingsChanged, sample: result.sample },
      result.noChanges ? 'school content up to date' : 'school content loaded',
    );
  } catch (err) {
    console.error(`Could not load school content from ${file}:\n${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const provider = createProvider(config);
if (provider.name === 'meta' && !isMetaConfigured(config)) {
  logger.warn('WHATSAPP_PROVIDER=meta but Meta credentials are missing; webhook will answer 503');
}

const runPurge = () => {
  try {
    const purged = purgeExpiredData(db, config.MESSAGE_LOG_RETENTION_DAYS);
    logger.info({ purged }, 'retention purge completed');
  } catch (err) {
    logger.error({ err }, 'retention purge failed');
  }
};
runPurge();
const purgeTimer = setInterval(runPurge, 24 * 60 * 60 * 1000);
purgeTimer.unref();

const pipeline = buildPipelineDeps({ config, db, provider, logger });
const app = createApp({ config, db, provider, logger, pipeline });

if (provider instanceof LinkedDeviceProvider) {
  logger.warn('TEMPORARY linked WhatsApp mode: use a spare number only (see docs/linked-whatsapp.md)');
  provider
    .start(async (message) => {
      await handleIncoming(pipeline, message);
    }, logger, () => shutdown('linked WhatsApp replaced'))
    .catch((err: unknown) => {
      if (err instanceof AppError) console.error(`\n${err.publicMessage}\n`);
      else logger.error({ error: safeError(err) }, 'could not start linked WhatsApp');
      process.exit(1);
    });
}
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT, provider: provider.name, env: config.NODE_ENV }, 'EDUBOT server started');
  if (config.STUDENT_SERVICES_ENABLED) {
    logger.info(
      { realDataAllowed: realDataAllowed(config), demoTrial: Boolean(config.DEMO_TRIAL_REF) },
      realDataAllowed(config) ? 'student services: real data allowed' : 'student services: DEMO-ONLY (made-up people only)',
    );
  }
  if (provider.name === 'simulator') {
    logger.info(`Simulator: http://localhost:${config.PORT}/simulator.html`);
  }
});

const shutdown = (signal: string) => {
  logger.info({ signal }, 'shutting down');
  clearInterval(purgeTimer);
  if (provider instanceof LinkedDeviceProvider) provider.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
