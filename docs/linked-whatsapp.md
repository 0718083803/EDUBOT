# Temporary: EDUBOT on WhatsApp from this PC (while Meta verification is pending)

This runs EDUBOT on **this PC**, linked to a WhatsApp number the same way WhatsApp Web is.
Parents message that number; the PC reads each message and EDUBOT replies automatically. It's
the same bot, school information and privacy rules as the official version.

## ⚠️ Read this first

- **This is not an official WhatsApp API.** WhatsApp's terms don't allow automated or unofficial
  clients, and WhatsApp **may ban the number**, permanently and without warning.
- **Use a SPARE SIM, never the school's main number.** If it's banned, only the spare is lost,
  and the main number stays safe for the official Meta setup.
- **The PC must stay on, awake and online.** If it sleeps, loses power or loses internet, EDUBOT
  stops answering until it's back. Messages sent meanwhile are answered when it returns, as long as
  they're less than 24 hours old.
- The phone with the spare SIM must connect to the internet **at least every 14 days**, or
  WhatsApp unlinks the PC.
- **Switch it off once Meta verification is approved** and move parents to the official number.

What EDUBOT does here: it answers **one-to-one chats only**. It never replies in groups, status
updates or channels, and never starts a conversation. Messages typed on the phone itself are
ignored, so staff can still reply to a parent by hand. Buttons and lists appear as text, and
parents can type any option.

---

## 1. Prepare the spare phone

1. Put the spare SIM in a phone and install **WhatsApp** (or **WhatsApp Business**).
2. Register the number and set the profile:
   - **name:** *EduVest Assistant*
   - **photo:** the school logo
   - **About:** *Automated assistant for EduVest. For urgent matters call the office.*
3. Keep the phone charged and on Wi-Fi or data.

## 2. One-time setup on this PC

In PowerShell, in the EDUBOT folder:

```powershell
Copy-Item .env.whatsapp.example .env.whatsapp
```

Make a secret for the privacy coding of phone numbers:

```powershell
-join ((48..57) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
```

Open the file and paste the result after `PHONE_HASH_SECRET=`:

```powershell
notepad .env.whatsapp
```

Save and close Notepad.

**Stop the PC from sleeping:** go to **Settings → System → Power** and set **"When plugged in, put my
device to sleep after"** to **Never**.

## 3. Start EDUBOT and link the phone

```powershell
npm run whatsapp
```

After a few seconds a **QR code** appears in the terminal. On the spare phone:

1. Open WhatsApp → **⋮ / Settings → Linked devices → Link a device**.
2. Scan the QR code on the PC screen.

The terminal shows `linked WhatsApp connected: EDUBOT is answering messages`. From **another
phone**, send **hi** to the spare number. EDUBOT replies after a short "typing…".

Keep the PowerShell window **open**. Closing it stops EDUBOT. To stop on purpose, press
**Ctrl+C** in it.

Next time, just run `npm run whatsapp` again. No new QR code is needed.

## 4. Updating school information

Edit `data/content/school-content.json` as usual ([managing-content.md](managing-content.md)),
check it with `npm run content:check`, then stop EDUBOT (Ctrl+C) and run `npm run whatsapp`
again. The new content is loaded at start-up.

## Questions EDUBOT couldn't answer

Run `npm run unanswered` in a second PowerShell window (EDUBOT can keep running) to see what
parents asked that the bot couldn't answer, most asked first. Details:
[managing-content.md](managing-content.md#finding-out-what-to-add-questions-edubot-couldnt-answer).

## Testers teaching the bot

Trusted testers can suggest answers with `teach: ...`; you approve them with
`npm run suggestions`. See [tester-teaching.md](tester-teaching.md).

## Problems

| What you see | Do |
|---|---|
| `Missing .env.whatsapp` / `not found` | Do step 2 |
| `PHONE_HASH_SECRET: … production` | Paste a fresh secret into `.env.whatsapp` (step 2) |
| QR code too big or garbled | Maximise the PowerShell window, or zoom out with Ctrl+minus, then wait for the next QR code |
| `disconnected; reconnecting` with `"status":440` again and again, or `another EDUBOT … is using this WhatsApp link` | More than one EDUBOT WhatsApp window is open. Press Ctrl+C in **all** of them, then start **one** with `npm run whatsapp`. (New versions refuse to start a second copy: `EDUBOT WhatsApp is already running`.) |
| `linked WhatsApp was logged out` | The PC was unlinked on the phone, or the number was blocked. Delete the `data\wa-auth` folder, run `npm run whatsapp` and scan again. If WhatsApp says the number is banned, stop using this method |
| `disconnected; reconnecting` | Internet dropped; EDUBOT retries on its own |
| No reply at all | Is the PowerShell window still open and the PC awake? Is the spare phone online? |

## Privacy and security

- The `data\wa-auth` folder holds the login for the spare WhatsApp number. Anyone who copies it
  can use that WhatsApp. Never share it or put it on a USB stick. It's excluded from git.
- Protect the PC with a password and lock it when you're away (Windows key + L).
- As in the official version, EDUBOT stores **no message text**. It keeps a coded record that a
  message was sent, for 90 days.
- The WhatsApp chats themselves stay on the spare phone, as with any WhatsApp account.

## Switching to the official version

When Meta approves the business:

1. Stop EDUBOT on the PC (Ctrl+C).
2. On the spare phone go to **Linked devices** and log out the EDUBOT device. Then delete the
   `data\wa-auth` folder.
3. Publish the Meta app and test the official number ([meta-setup.md](meta-setup.md)).
4. Tell parents the official number, and set the spare number's **About** to point there.
