import type {
  OutgoingMessage,
  ParsedWebhook,
  ProviderName,
  SendResult,
  SubscriptionResponse,
  WebhookRequest,
} from './types.js';

/**
 * The single seam between EDUBOT and WhatsApp.
 *
 * Bot logic, the webhook route and the simulator route depend ONLY on this interface.
 * Swapping the simulator for Meta Cloud API is a configuration change (WHATSAPP_PROVIDER).
 */
export interface WhatsAppProvider {
  readonly name: ProviderName;

  /** Can this connection send PDF documents? (Meta: not until its own stage.) */
  readonly supportsDocuments: boolean;

  /** Send one message to a user. Throws on failure. */
  send(message: OutgoingMessage): Promise<SendResult>;

  /**
   * Turn a raw webhook request into provider-neutral messages and status updates.
   * Receives the untouched raw body so providers can verify signatures (Phase 7).
   * Throws AppError on invalid / unauthenticated input.
   */
  parseWebhook(request: WebhookRequest): ParsedWebhook;

  /** Handle the webhook subscription handshake (GET /webhook). */
  verifySubscription(query: Record<string, unknown>): SubscriptionResponse;
}
