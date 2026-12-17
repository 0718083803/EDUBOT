import { isMetaConfigured, type AppConfig } from '../config.js';
import { AppError } from '../errors.js';
import type { WhatsAppProvider } from './provider.js';
import type { OutgoingMessage, ParsedWebhook, SendResult, SubscriptionResponse, WebhookRequest } from './types.js';

/**
 * Meta WhatsApp Cloud API provider — STUB (Phase 1).
 *
 * The real implementation arrives in Phase 7 and will:
 *  - send via POST https://graph.facebook.com/{version}/{PHONE_NUMBER_ID}/messages (Bearer token)
 *  - verify X-Hub-Signature-256 (HMAC-SHA256 of the RAW body with META_APP_SECRET)
 *  - answer the GET handshake (hub.mode / hub.verify_token / hub.challenge)
 *  - map Meta's payloads to IncomingMessage / StatusUpdate
 *
 * Until then every method fails safely with a clear, non-secret error and never
 * contacts Meta, so nothing can be sent or accepted by accident.
 */
export class MetaCloudProvider implements WhatsAppProvider {
  readonly name = 'meta' as const;
  private readonly configured: boolean;

  constructor(config: AppConfig) {
    this.configured = isMetaConfigured(config);
  }

  async send(_message: OutgoingMessage): Promise<SendResult> {
    throw this.unavailable();
  }

  parseWebhook(_request: WebhookRequest): ParsedWebhook {
    throw this.unavailable();
  }

  verifySubscription(_query: Record<string, unknown>): SubscriptionResponse {
    throw this.unavailable();
  }

  private unavailable(): AppError {
    return this.configured
      ? new AppError(501, 'provider_not_implemented', 'WhatsApp Cloud API integration is not enabled yet')
      : new AppError(503, 'provider_not_configured', 'WhatsApp Cloud API is not configured');
  }
}
