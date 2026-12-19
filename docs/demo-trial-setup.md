# Demo-only trial: setting up Render and Meta

Plan: [demo-trial-plan.md](demo-trial-plan.md). Testers use real WhatsApp, with **made-up learners only**.
EDUBOT refuses anyone not marked demo unless both real-data references are set, and the trial sets neither.

You do these steps yourself in your own Render and Meta accounts. Secrets go only into Render's settings,
never into chat or files in the repository.

**Secrets file:** `C:\dev\edubot-trial\FOR-RENDER.txt` (outside the repository) holds three values made for
the trial: `ESMS_KEYS`, `PHONE_HASH_SECRET` and `META_VERIFY_TOKEN`. Copy them from there.

## 0. First: revoke the exposed token
The Meta access token that was pasted into chat earlier must be replaced. In Meta Business settings,
**System users → edubot → Revoke tokens** (or remove the token where it was created). Then make a
new one only when you need it (step 2).

## 1. Meta: the test number and your testers
1. Open <https://developers.facebook.com/apps> → your app → **WhatsApp → API Setup**.
2. Under **From**, choose the **test number** Meta gave the app. Copy its **Phone number ID**
   (a long number, not the phone number itself).
3. Under **To** → **Manage phone number list**, add each tester's WhatsApp number (Meta allows up to 5).
   Each tester gets a code from Meta on WhatsApp and you enter it to confirm them.
4. **App secret:** **App settings → Basic → App secret → Show**.

## 2. Meta: the access token
- **Try first:** a token that doesn't expire, using a system user ([meta-setup.md](meta-setup.md) step 3).
  If Meta allows it before business verification, use it.
- **Otherwise:** the **temporary token** on the API Setup page. It lasts about 24 hours, so on each test day
  copy a fresh one into Render (**Environment → META_ACCESS_TOKEN → Save**; Render restarts the service,
  which also wipes the trial data, see step 6).

## 3. Render: a separate trial service
Your existing `edubot` service is not changed.

1. Render dashboard → **New → Web Service** → the **EDUBOT** repository → Language **Docker** →
   Instance type **Free**. Name: `edubot-trial`.
2. **Environment variables:**

   | Name | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `WHATSAPP_PROVIDER` | `meta` |
   | `SCHOOL_NAME` | `EduVest Learning Institution` |
   | `PHONE_HASH_SECRET` | from FOR-RENDER.txt |
   | `META_ACCESS_TOKEN` | step 2 |
   | `META_PHONE_NUMBER_ID` | the test number's Phone number ID (step 1) |
   | `META_APP_SECRET` | step 1 |
   | `META_VERIFY_TOKEN` | from FOR-RENDER.txt |
   | `STUDENT_SERVICES_ENABLED` | `true` |
   | `ESMS_INTEGRATION_ENABLED` | `true` |
   | `ESMS_KEYS` | from FOR-RENDER.txt (the whole `k1:…` text) |
   | `DEMO_TRIAL_REF` | e.g. `School go-ahead for demo-only trial, 2026-12-19` |

   Leave `STUDENT_DATA_APPROVAL_REF`, `SECURITY_REVIEW_REF` and `TESTER_NUMBERS` **unset**.
3. **Advanced → Health check path:** `/health`. Then **Create Web Service**.
4. In **Logs**, look for `EDUBOT server started` and
   `student services: DEMO-ONLY (made-up people only)`.
   If the deploy fails, the log names the wrong setting (never its value).
5. Open `https://<your-trial-address>.onrender.com/health`: it should say `"status":"ok"`.
   Send me the address (it isn't secret) and I'll check it.

## 4. Meta: point the webhook at the trial
An app has **one** webhook address, so this moves the app's webhook to the trial service.
(The live FAQ bot isn't using Meta yet, so nothing else is affected.)

1. **WhatsApp → Configuration → Webhook → Edit**.
2. **Callback URL:** `https://<your-trial-address>.onrender.com/webhook`.
   **Verify token:** `META_VERIFY_TOKEN` from FOR-RENDER.txt. **Verify and save.**
3. **Webhook fields:** **Subscribe** to **messages**.
4. From your own phone (added in step 1), send **hi** to the test number. You should get the menu.

## 5. Keep it awake
UptimeRobot: a new **HTTP(s)** monitor on `https://<your-trial-address>.onrender.com/health`, every 5 minutes.

## 6. What to expect on the free plan
- Any restart or redeploy (including a new token) **wipes the trial database**. ESMS notices and re-sends
  the families and marks automatically; testers then need **a new code**.
- If the service slept, the first message can take up to a minute to answer.

## 7. Then ESMS (I do this part)
Once `/health` works, tell me the trial address and the testers' WhatsApp numbers. I'll rebuild the ESMS
rehearsal copy with them as made-up parents, pointed at the trial service, and we do a dry run with your
phone first.

## 8. Ending the trial
1. Render: delete `edubot-trial`.
2. Meta: remove the testers from the phone number list; revoke the trial token if it was a permanent one.
3. Delete `C:\dev\edubot-trial` and the rehearsal folder (I can do this on request).
