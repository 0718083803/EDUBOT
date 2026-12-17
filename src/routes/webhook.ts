import express, { Router } from 'express';
import { handleWebhook, type PipelineDeps } from '../bot/pipeline.js';
import { AppError } from '../errors.js';
import { safeError } from '../logger.js';

/**
 * WhatsApp webhook endpoint (provider-agnostic).
 *
 *   GET  /webhook  → provider.verifySubscription(query)   (Meta handshake in Phase 7)
 *   POST /webhook  → raw body preserved → provider.parseWebhook() → acknowledge → process
 *
 * The body is read with express.raw() so the exact bytes reach the provider — required
 * for Meta's X-Hub-Signature-256 HMAC check (Phase 7). Do NOT mount express.json()
 * in front of this router.
 *
 * Processing happens after the 200 response is sent, so slow bot work never makes the
 * provider retry. (Phase 7 may move this onto a durable queue.)
 */
export function webhookRouter(deps: PipelineDeps): Router {
  const router = Router();

  router.get('/webhook', (req, res) => {
    const result = deps.provider.verifySubscription(req.query as Record<string, unknown>);
    res.status(result.status).type('text/plain').send(result.body);
  });

  router.post('/webhook', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const rawBody: unknown = req.body;
    if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
      throw new AppError(400, 'empty_body', 'Request body is required');
    }
    const parsed = deps.provider.parseWebhook({ rawBody, headers: req.headers });

    res.status(200).json({ received: true });

    setImmediate(() => {
      handleWebhook(deps, parsed).catch((err: unknown) => deps.logger.error({ error: safeError(err) }, 'webhook processing failed'));
    });
  });

  return router;
}
