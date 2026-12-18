# Connecting EDUBOT to WhatsApp (Meta)

This guide covers the Meta side of going live. Do it **together with**
[deploying-render.md](deploying-render.md) (free) or [deploying.md](deploying.md) (own server): the server must be running on its HTTPS address before Meta will
accept the webhook (step 6).

> Meta changes the names of its screens from time to time. If a button below is called
> something slightly different, look for the closest match. The values you need do not change.

You will end up with **five values** for the server's `.env` file:

| `.env` setting | What it is | Where it comes from |
|---|---|---|
| `META_PHONE_NUMBER_ID` | A long **number Meta gives your phone number**, e.g. `109876543210`. **Not** the phone number itself | Step 2 |
| `META_ACCESS_TOKEN` | Permanent password EDUBOT uses to send messages | Step 3 |
| `META_APP_SECRET` | Secret Meta uses to sign every message it forwards, so nobody can fake one | Step 4 |
| `META_VERIFY_TOKEN` | Text **you make up**, typed in two places | Step 5 |
| `DOMAIN` | The server's web address, e.g. `eduvest-bot.duckdns.org` | [deploying.md](deploying.md) |

🔒 Never send these values by WhatsApp, email or chat, and never put them in git. Paste them
straight into `.env` on the server.

---

## 1. Open the app

Go to <https://developers.facebook.com/apps/>, open the school's app (the one with the
**WhatsApp** product), then **WhatsApp → API Setup**. This is the "API testing" page you
already have.

## 2. Add the school's phone number → `META_PHONE_NUMBER_ID`

**The phone number is entered here, in Meta, not in EDUBOT.**

1. On **API Setup**, under *Send and receive messages* / *Step 5*, click **Add phone number**.
   (Or open **WhatsApp Manager → Account tools → Phone numbers → Add phone number**.)
2. Fill in the business profile: **display name** (what parents see, e.g. *EduVest Learning
   Institution*), category (*Education*) and description.
3. Enter the school's number in international format and choose **SMS** or **voice call**. Type
   the code you receive.
4. Back on **API Setup**, choose the school number in the **From** dropdown. Underneath it, Meta
   shows the **Phone number ID**. Copy that number into `.env`:

   ```
   META_PHONE_NUMBER_ID=109876543210
   ```

   EDUBOT refuses to start in production if this looks like a phone number (`+263…`), so a
   mix-up is caught straight away.

⚠️ **Read before adding the number:**
- A number can't be on the normal **WhatsApp** or **WhatsApp Business app** and on the Cloud API
  at the same time, unless Meta offers you the *coexistence* option for a WhatsApp Business app
  number while you add it. Otherwise WhatsApp on that phone has to be deleted first, and old
  chats will not move across. If the office relies on that phone's WhatsApp chats, back them up
  first or use a different number.
- Meta reviews the display name. Until it's approved, messages may show the number instead of
  the name.
- Meta may ask for **business verification** (company documents) before the number can message
  many people. Start that early under **Business settings → Security centre**.

## 3. Permanent access token → `META_ACCESS_TOKEN`

The token on the API Setup page **expires after 24 hours**. Do not use it for the live bot.
Create a permanent one:

1. Open <https://business.facebook.com/settings> → **Users → System users → Add**. Name it
   `edubot`, role **Admin**.
2. **Assign assets**: give it the school's **app** (full control) and the **WhatsApp account**
   (full control).
3. Click **Generate new token** → choose the app → expiry **Never** → tick
   `whatsapp_business_messaging` and `whatsapp_business_management` → **Generate**.
4. Copy it into `.env` (Meta shows it only once):

   ```
   META_ACCESS_TOKEN=EAAG...
   ```

## 4. App secret → `META_APP_SECRET`

In the app: **App settings → Basic → App secret → Show** (Meta asks for your Facebook password).

```
META_APP_SECRET=0123abcd...
```

## 5. Verify token → `META_VERIFY_TOKEN`

Make up a long random text. On the server you can generate one with:

```
openssl rand -hex 24
```

```
META_VERIFY_TOKEN=3f9c0e...
```

Keep it handy for step 6.

## 6. Connect the webhook (server must be running)

Start EDUBOT first ([deploying.md](deploying.md), step 6) and check that
`https://YOUR-DOMAIN/health` opens in a browser.

1. In the app: **WhatsApp → Configuration → Webhook → Edit**.
2. **Callback URL:** `https://YOUR-DOMAIN/webhook`
3. **Verify token:** the same text as `META_VERIFY_TOKEN`.
4. Click **Verify and save**. If Meta says it couldn't validate the URL, see *Troubleshooting*.
5. Under **Webhook fields**, click **Subscribe** next to **messages**. (Nothing else is needed.)

## 7. Privacy policy

Meta needs a public privacy policy link before the app can go Live. EDUBOT serves one at
`https://YOUR-DOMAIN/privacy`, built from the bot's real settings (retention days, session
length, office contacts).

1. **Have an authorised school representative read and approve that page first.** Ask for
   changes if anything needs to be added (e.g. the school's data protection contact).
2. Then, in the app: **App settings → Basic → Privacy policy URL** →
   `https://YOUR-DOMAIN/privacy` → **Save changes**.

## 8. Switch the app to Live

At the top of the app dashboard, switch **App mode** from *Development* to **Live**. In
Development mode only people added as testers can message the bot.

## 9. Test it

From your own phone, send **hi** to the school number. You should get the EDUBOT welcome. Then try
"How much are school fees?" and "Where is the school?".

Check the server log (no message text or phone numbers will appear in it):

```
docker compose logs --tail 50 edubot
```

---

## Troubleshooting

| What you see | Likely cause |
|---|---|
| Meta: *"The callback URL or verify token couldn't be validated"* | Server not reachable on HTTPS yet (open `/health` in a browser), or the verify token in Meta and `.env` differ. After changing `.env`, run `docker compose up -d` |
| Messages arrive but no reply | `docker compose logs edubot`. Look for `meta_190` (token expired or wrong, redo step 3), `meta_100` (wrong `META_PHONE_NUMBER_ID`), `meta_131047` (24-hour window: only happens if EDUBOT messages someone who hasn't written recently) |
| Log shows `invalid_signature` | `META_APP_SECRET` is wrong (step 4) |
| Nothing at all in the log when you message | Webhook not subscribed to **messages** (step 6.5), or app still in Development mode with your number not a tester (step 8) |
| EDUBOT won't start: `META_… is required in production` | A value is missing from `.env`. The message names the setting, never its value |

## Costs

EDUBOT only **replies** to parents who message the school (Meta calls these *service* messages).
Meta's production-setup page (December 2026) says each business phone number gets **1,000 free
service messages a month**. After that, and for announcements (Phase 5), Meta charges, so add a
payment method in **Billing Hub** before the free messages run out. Check
<https://developers.facebook.com/docs/whatsapp/pricing> for current prices.

The rate limit (`RATE_LIMIT_PER_MINUTE`) stops one phone from using up the free messages.
