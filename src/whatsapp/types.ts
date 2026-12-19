/**
 * Provider-neutral WhatsApp message types. The bot only ever speaks these;
 * each provider translates to/from its own wire format.
 */

/** linked = temporary WhatsApp Web–style link on a spare number (see docs/linked-whatsapp.md). */
export type ProviderName = 'simulator' | 'meta' | 'linked';

/** A message received from a WhatsApp user. */
export interface IncomingMessage {
  /** Provider message id — unique, used for duplicate protection. */
  id: string;
  /** Sender phone number, E.164 (e.g. +263770000001). */
  from: string;
  /** ISO-8601 time the provider says it was sent. */
  timestamp: string;
  /** 'unsupported' = anything that is not text or a menu tap (photo, voice note, location…). */
  type: 'text' | 'interactive' | 'unsupported';
  /** What kind of unsupported content was sent (type = unsupported), e.g. 'image'. */
  unsupportedKind?: string;
  /** Free text (type = text). */
  text?: string;
  /** Id of the tapped button / list row (type = interactive). */
  replyId?: string;
  /** Visible title of the tapped button / list row (type = interactive). */
  replyTitle?: string;
  /**
   * true when `from` is NOT a number WhatsApp confirmed (PC linked mode, number hidden: `from` is a
   * private-id stand-in). Fine for menus; student records are always refused for such a sender.
   */
  senderUnconfirmed?: true;
}

export interface ReplyButton {
  id: string;
  title: string; // WhatsApp limit: 20 characters
}

export interface ListRow {
  id: string;
  title: string; // WhatsApp limit: 24 characters
  description?: string; // WhatsApp limit: 72 characters
}

export interface ListSection {
  title: string;
  rows: ListRow[];
}

// Limits are defined and checked in ./limits.ts.
export type OutgoingMessage =
  | { to: string; type: 'text'; text: string }
  | { to: string; type: 'buttons'; body: string; buttons: ReplyButton[]; footer?: string }
  | { to: string; type: 'list'; body: string; buttonLabel: string; sections: ListSection[]; footer?: string }
  | { to: string; type: 'template'; templateName: string; language: string; params: string[] }
  // A PDF drawn in memory for a verified parent (documents stage). Never written to disk or logged.
  | { to: string; type: 'document'; fileName: string; mimeType: 'application/pdf'; data: Buffer; caption?: string };

export interface SendResult {
  /** Provider message id of the sent message (used for delivery tracking). */
  messageId: string;
}

export type DeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';

/** A delivery-status notification for a message we sent. */
export interface StatusUpdate {
  messageId: string;
  status: DeliveryStatus;
  recipient: string;
  timestamp: string;
  errorCode?: string;
}

/** Raw HTTP input to a webhook, preserved exactly as received (needed for signature checks). */
export interface WebhookRequest {
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

export interface ParsedWebhook {
  messages: IncomingMessage[];
  statuses: StatusUpdate[];
}

/** Result of the GET subscription handshake. */
export interface SubscriptionResponse {
  status: number;
  body: string;
}
