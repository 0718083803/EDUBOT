import { Router } from 'express';
import { loadBotContext } from '../bot/content.js';
import type { DB } from '../db/index.js';
import { SUGGESTION_RETENTION_DAYS } from '../bot/teaching.js';
import { UNANSWERED_RETENTION_DAYS } from '../db/unanswered.js';

/**
 * Public privacy notice at GET /privacy — Meta requires a privacy policy URL before the app can
 * go Live. Built from the SAME settings the bot uses (retention days, session minutes, office
 * contacts), so it can never promise something the system doesn't do.
 *
 * ⚠️ The school must approve this wording before it is published (see docs/meta-setup.md).
 */
export function privacyRouter(db: DB, opts: { schoolName: string; retentionDays: number; studentServices?: boolean }): Router {
  const router = Router();
  router.get('/privacy', (_req, res) => {
    const ctx = loadBotContext(db, opts);
    res.type('html').send(privacyPage(ctx.schoolName, ctx.retentionDays, ctx.sessionMinutes, ctx.profile, opts.studentServices ?? false));
  });
  return router;
}

/** Shown only when STUDENT_SERVICES_ENABLED. Must match what src/students/ actually does. */
const STUDENT_SERVICES_ITEMS = `
  <li><strong>Learners' records</strong> (results, fee balances, attendance) are shown only to a
  parent or guardian the school has registered for that learner, from the WhatsApp number the
  school has on file, after they enter a one-time code from the school office and agree to receive
  records here. Only records the school has published are shown. Verification lasts 90 days.
  Type <em>stop records</em> at any time to stop.</li>
  <li>Each time records are looked at, we record <strong>who looked, which learner, which type of
  record and when</strong> (not the record itself) for <strong>1 year</strong>, so the school can
  check that records are only seen by the right people. Verification codes are stored only in a
  scrambled (hashed) form.</li>`;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function privacyPage(
  schoolName: string,
  retentionDays: number,
  sessionMinutes: number,
  profile: { officePhone: string; officeEmail: string; schoolAddress: string },
  studentServices = false,
): string {
  const name = esc(schoolName);
  const contact = [
    profile.officePhone && `Phone / WhatsApp: ${esc(profile.officePhone)}`,
    profile.officeEmail && `Email: ${esc(profile.officeEmail)}`,
    profile.schoolAddress && `Address: ${esc(profile.schoolAddress)}`,
  ].filter(Boolean);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy notice: ${name} WhatsApp assistant (EDUBOT)</title>
<style>
  body { font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 44rem; margin: 2rem auto; padding: 0 1rem; color: #1f2933; }
  h1 { font-size: 1.6rem; } h2 { font-size: 1.15rem; margin-top: 2rem; }
  footer { margin-top: 3rem; font-size: .9rem; color: #52606d; }
</style>
</head>
<body>
<h1>Privacy notice: ${name} WhatsApp assistant (EDUBOT)</h1>
<p>EDUBOT is an automated WhatsApp assistant that answers general questions about ${name}:
fees, enrolment, campuses, uniforms, transport and school life. This notice explains what
happens to your information when you message it.</p>

<h2>What we keep</h2>
<ul>
  <li><strong>We do not store the text of messages the assistant answers.</strong> Each message
  is read to choose an answer and is then discarded.</li>
  <li><strong>Questions the assistant cannot answer</strong> are kept for
  <strong>${UNANSWERED_RETENTION_DAYS} days</strong> so the school can see which information to add.
  They are stored <strong>without your phone number</strong>, and any phone numbers, other long
  numbers and email addresses in them are removed first. They are then deleted automatically.</li>
  <li>We keep a record that a message was sent or received (the date and the type of message),
  linked to a coded (hashed) form of your phone number, for <strong>${retentionDays} days</strong>.
  It is then deleted automatically. We use it to check that the service works and how much it is used.</li>
  <li>To understand follow-up questions, EDUBOT remembers where you are in the conversation
  (for example which topic you last asked about) for <strong>${sessionMinutes} minutes</strong>.
  This is linked to your phone number and deleted when it expires.</li>
  <li><strong>School-appointed testers only:</strong> answers a tester suggests with
  <em>teach:</em> are kept with the question and the tester's name (not their number) until the
  school approves or rejects them, and for at most <strong>${SUGGESTION_RETENTION_DAYS} days</strong>.
  A suggestion is never shown to anyone unless the school approves it.</li>
${studentServices ? STUDENT_SERVICES_ITEMS : ''}
</ul>

<h2>What EDUBOT does not do</h2>
<ul>
  ${studentServices
    ? "<li>It never shows a learner's records to anyone the school has not registered and verified for that learner.</li>"
    : "<li>It does not show or collect learners' records, results, fee balances or attendance.</li>"}
  <li>It does not send marketing or announcements.</li>
  <li>It does not sell or share your information for advertising.</li>
</ul>
<p>Please do not send passwords, PINs, bank card details or other sensitive information.</p>

<h2>WhatsApp and Meta</h2>
<p>Messages are delivered through WhatsApp, a service of Meta Platforms. WhatsApp's own terms
and privacy policy apply to how WhatsApp handles your messages.</p>

<h2>Your choices</h2>
<p>You can stop using the assistant at any time by not sending further messages. To ask about
your information, or to ask us to delete it sooner, contact the school:</p>
${contact.length ? `<ul>${contact.map((c) => `<li>${c}</li>`).join('')}</ul>` : '<p>Please contact the school office.</p>'}

<footer>${name} · EDUBOT</footer>
</body>
</html>`;
}
