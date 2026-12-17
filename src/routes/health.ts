import { Router } from 'express';
import type { DB } from '../db/index.js';
import { pingDatabase } from '../db/index.js';
import type { WhatsAppProvider } from '../whatsapp/provider.js';

export function healthRouter(db: DB, provider: WhatsAppProvider): Router {
  const router = Router();
  router.get('/health', (_req, res) => {
    const dbOk = pingDatabase(db);
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      database: dbOk ? 'ok' : 'unavailable',
      provider: provider.name,
    });
  });
  return router;
}
