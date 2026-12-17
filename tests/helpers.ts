import type { Express } from 'express';
import type { Logger } from 'pino';
import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { openDatabase, type DB } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { createLogger } from '../src/logger.js';
import { createProvider } from '../src/whatsapp/index.js';
import type { WhatsAppProvider } from '../src/whatsapp/provider.js';

/** Collects every line pino writes, exactly as it would reach stdout. */
export class CapturedOutput {
  readonly lines: string[] = [];
  write(chunk: string): void {
    this.lines.push(chunk);
  }
  get text(): string {
    return this.lines.join('');
  }
  get records(): Array<Record<string, unknown>> {
    return this.lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  }
}

export interface TestContext {
  app: Express;
  db: DB;
  config: AppConfig;
  provider: WhatsAppProvider;
  logger: Logger;
  output: CapturedOutput;
}

export function makeTestContext(
  env: Record<string, string> = {},
  overrides: { provider?: WhatsAppProvider } = {},
): TestContext {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: ':memory:', LOG_LEVEL: 'debug', ...env });
  const db = openDatabase(config.DATABASE_PATH);
  runMigrations(db);
  const output = new CapturedOutput();
  const logger = createLogger(config.LOG_LEVEL, output);
  const provider = overrides.provider ?? createProvider(config);
  const app = createApp({ config, db, provider, logger });
  return { app, db, config, provider, logger, output };
}

/** Waits until fn() is truthy (for work done after the HTTP response, e.g. webhook processing). */
export async function waitFor(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Synthetic test phone numbers (Zimbabwe format, not real subscribers). */
export const TEST_PHONE = '+263770000001';
export const TEST_PHONE_2 = '+263770000002';
