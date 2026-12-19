import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pino, type Logger } from 'pino';
import { AppError } from '../errors.js';
import { safeError } from '../logger.js';
import { isPersonalChat, phoneFromJid, senderId, toIncomingLinked, toPlainText } from './linkedMapping.js';
import type { WhatsAppProvider } from './provider.js';
import type { IncomingMessage, OutgoingMessage, ParsedWebhook, SendResult, SubscriptionResponse } from './types.js';

/**
 * TEMPORARY bridge while Meta verification is pending: runs EDUBOT on a WhatsApp number that is
 * linked to this computer like WhatsApp Web (scan a QR code once).
 *
 * ⚠️ Not an official WhatsApp API. WhatsApp may ban numbers that use unofficial clients, so use
 * a SPARE number, never the school's main number. See docs/linked-whatsapp.md.
 *
 * Safety behaviour:
 *  - replies only in one-to-one chats, never in groups, status updates or channels
 *  - never answers the phone's own messages (staff can still reply by hand)
 *  - never starts a conversation; skips messages older than 24 hours
 *  - shows "typing…" for a moment before each reply, like a person
 *  - the WhatsApp library's own logging is OFF (it can contain message text and numbers)
 *  - the login keys live in WA_AUTH_DIR (data/wa-auth): treat that folder like a password
 */

type Handler = (message: IncomingMessage) => Promise<void>;

const LOCK_FILE = 'edubot.lock';

/** True when a process with this id is running. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Makes sure only ONE EDUBOT uses this WhatsApp link. Two copies on the same link keep
 * knocking each other off (WhatsApp status 440, "connection replaced"). A lock left behind
 * by a copy that has stopped is taken over.
 */
export function acquireLinkLock(authDir: string, pid = process.pid): void {
  mkdirSync(authDir, { recursive: true });
  const path = join(authDir, LOCK_FILE);
  let other = NaN;
  try {
    other = Number(readFileSync(path, 'utf8').trim());
  } catch {
    // no lock yet
  }
  if (Number.isInteger(other) && other > 0 && other !== pid && isRunning(other)) {
    throw new AppError(
      409,
      'already_running',
      `EDUBOT WhatsApp is already running on this PC (process ${other}). Use that window, or close it (Ctrl+C) before starting another.`,
    );
  }
  writeFileSync(path, String(pid));
}

export function releaseLinkLock(authDir: string, pid = process.pid): void {
  const path = join(authDir, LOCK_FILE);
  try {
    if (Number(readFileSync(path, 'utf8').trim()) === pid) rmSync(path, { force: true });
  } catch {
    // already gone
  }
}
type Socket = Awaited<ReturnType<typeof import('@whiskeysockets/baileys').makeWASocket>>;

const MAX_REPLY_TARGETS = 20_000;

export class LinkedDeviceProvider implements WhatsAppProvider {
  readonly name = 'linked' as const;
  readonly supportsDocuments = true;
  private sock: Socket | undefined;
  private open = false;
  private stopped = false;
  private retries = 0;
  /** EDUBOT sender id → the chat to reply to (phone or private-id chat). */
  private readonly replyTo = new Map<string, string>();

  constructor(private readonly authDir: string) {}

  /** Connects and keeps the connection alive. Shows a QR code in the terminal when pairing is needed. */
  async start(handler: Handler, logger: Logger, onGiveUp: () => void = () => undefined): Promise<void> {
    acquireLinkLock(this.authDir);
    const baileys = await import('@whiskeysockets/baileys');
    const { default: qrcode } = await import('qrcode-terminal');
    let resets = 0;

    const connect = async () => {
      if (this.stopped) return;
      mkdirSync(this.authDir, { recursive: true });
      const { state, saveCreds } = await baileys.useMultiFileAuthState(this.authDir);
      const sock = baileys.makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: baileys.Browsers.windows('EDUBOT'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
      });
      this.sock = sock;
      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', (update) => {
        if (update.qr) {
          console.log('\nScan this QR code with the SPARE WhatsApp phone:');
          console.log('WhatsApp → Settings → Linked devices → Link a device');
          console.log('(A new code appears every ~20 seconds: always scan the newest one.)\n');
          qrcode.generate(update.qr, { small: true });
        }
        if (update.connection === 'open') {
          this.open = true;
          this.retries = 0;
          resets = 0;
          logger.info('linked WhatsApp connected: EDUBOT is answering messages');
        }
        if (update.connection === 'close') {
          this.open = false;
          const status = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
          if (status === baileys.DisconnectReason.restartRequired) {
            // Normal right after scanning: WhatsApp asks for one reconnect to finish the link.
            logger.info('QR code accepted; finishing the link (keep this window open)…');
            void connect();
            return;
          }
          if (status === baileys.DisconnectReason.connectionReplaced) {
            // Another copy (on this PC or elsewhere) took over the same link. Fighting it makes
            // both drop every few seconds, so this copy steps aside.
            logger.error(
              'another EDUBOT (or WhatsApp Web) is using this WhatsApp link, so this copy has stopped. Keep only ONE EDUBOT WhatsApp window open',
            );
            this.stop();
            onGiveUp();
            return;
          }
          if (status === baileys.DisconnectReason.loggedOut) {
            // Unlinked on the phone, or an unfinished link. Forget the old login and offer a new QR code.
            if (++resets > 3) {
              logger.error('linked WhatsApp keeps refusing the login; the number may be blocked. Stopping');
              this.stopped = true;
              return;
            }
            logger.warn('linked WhatsApp login was refused or removed; clearing it and showing a new QR code');
            rmSync(this.authDir, { recursive: true, force: true });
            setTimeout(() => void connect(), 1_000);
            return;
          }
          const delay = Math.min(60_000, 2_000 * 2 ** this.retries++);
          logger.warn({ status, retryInSeconds: delay / 1000 }, 'linked WhatsApp disconnected; reconnecting');
          setTimeout(() => void connect(), delay);
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return; // history and sync events are never answered
        for (const raw of messages) {
          try {
            const jid = raw.key.remoteJid;
            if (raw.key.fromMe || !isPersonalChat(jid)) continue;
            let phone = phoneFromJid(jid) ?? phoneFromJid(raw.key.remoteJidAlt);
            if (!phone && jid.endsWith('@lid')) {
              phone = phoneFromJid(await sock.signalRepository.lidMapping.getPNForLID(jid).catch(() => null));
            }
            const from = senderId(jid, phone);
            const message = toIncomingLinked(
              {
                key: raw.key,
                messageTimestamp: raw.messageTimestamp as number | { toNumber(): number } | null | undefined,
                message: baileys.normalizeMessageContent(raw.message) as Record<string, unknown> | undefined,
              },
              from,
              Date.now(),
              phone !== null, // only a number WhatsApp itself gave counts as confirmed (never LID digits)
            );
            if (!message) continue;
            this.remember(message.from, jid);
            await sock.readMessages([raw.key]).catch(() => undefined);
            await handler(message);
          } catch (err) {
            logger.error({ error: safeError(err) }, 'failed to handle linked WhatsApp message');
          }
        }
      });
    };

    await connect();
  }

  stop(): void {
    this.stopped = true;
    this.sock?.end(undefined);
    releaseLinkLock(this.authDir);
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    const sock = this.sock;
    if (!sock || !this.open) throw new AppError(503, 'linked_not_connected', 'WhatsApp is not connected');
    const jid = this.replyTo.get(message.to) ?? `${message.to.replace(/^\+/, '')}@s.whatsapp.net`;
    if (message.type === 'document') {
      // Sent straight from memory; Baileys uploads it encrypted to WhatsApp. Nothing touches the disk.
      const sent = await sock.sendMessage(jid, {
        document: message.data,
        mimetype: message.mimeType,
        fileName: message.fileName,
        ...(message.caption ? { caption: message.caption } : {}),
      });
      return { messageId: sent?.key.id ?? `linked-${Date.now()}` };
    }
    const text = toPlainText(message);

    await sock.sendPresenceUpdate('composing', jid).catch(() => undefined);
    await new Promise((r) => setTimeout(r, Math.min(3_000, 800 + text.length * 5)));
    const sent = await sock.sendMessage(jid, { text });
    await sock.sendPresenceUpdate('paused', jid).catch(() => undefined);
    return { messageId: sent?.key.id ?? `linked-${Date.now()}` };
  }

  parseWebhook(): ParsedWebhook {
    throw new AppError(404, 'not_found', 'Not found');
  }

  verifySubscription(): SubscriptionResponse {
    return { status: 404, body: 'Not found' };
  }

  private remember(from: string, jid: string): void {
    this.replyTo.delete(from);
    this.replyTo.set(from, jid);
    if (this.replyTo.size > MAX_REPLY_TARGETS) {
      const oldest = this.replyTo.keys().next().value;
      if (oldest !== undefined) this.replyTo.delete(oldest);
    }
  }
}
