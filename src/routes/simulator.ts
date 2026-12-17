import express, { Router } from 'express';
import { handleIncoming, type PipelineDeps } from '../bot/pipeline.js';
import { clearSession } from '../bot/session.js';
import { getSetting } from '../db/settings.js';
import { AppError } from '../errors.js';
import { phoneSchema } from '../phone.js';
import { SimulatorProvider, simulatorInboundSchema, toIncomingMessage } from '../whatsapp/simulator.js';

/**
 * Local test-chat API, mounted only when WHATSAPP_PROVIDER=simulator.
 *
 * POST /sim/send converts the form input into an IncomingMessage and hands it to the SAME
 * handleIncoming() pipeline the webhook uses; replies come back through provider.send().
 *
 *   POST   /sim/send                  { from, text } or { from, replyId, replyTitle? }
 *   GET    /sim/conversations/:phone  transcript (both directions)
 *   DELETE /sim/conversations/:phone  clear transcript AND session ("new conversation")
 *   GET    /sim/status                 { contentIsSample } for the simulator banner
 */
export function simulatorRouter(deps: PipelineDeps & { provider: SimulatorProvider }): Router {
  const router = Router();
  router.use(express.json({ limit: '32kb' }));

  router.post('/sim/send', async (req, res) => {
    const parsed = simulatorInboundSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(400, 'invalid_message', parsed.error.issues[0]?.message ?? 'Invalid message');
    }
    const message = toIncomingMessage(parsed.data);
    deps.provider.recordInbound(message);
    const result = await handleIncoming(deps, message);
    res.json({ messageId: message.id, ...result, transcript: deps.provider.transcript(message.from) });
  });

  router.get('/sim/conversations/:phone', (req, res) => {
    res.json({ transcript: deps.provider.transcript(parsePhone(req.params.phone)) });
  });

  router.delete('/sim/conversations/:phone', (req, res) => {
    const phone = parsePhone(req.params.phone);
    deps.provider.clear(phone);
    clearSession(deps.db, phone);
    res.status(204).end();
  });

  router.get('/sim/status', (_req, res) => {
    res.json({ contentIsSample: getSetting(deps.db, 'content_is_sample') === '1' });
  });

  return router;
}

function parsePhone(value: unknown): string {
  const parsed = phoneSchema.safeParse(value);
  if (!parsed.success) throw new AppError(400, 'invalid_phone', 'Phone number must be in international format');
  return parsed.data;
}
