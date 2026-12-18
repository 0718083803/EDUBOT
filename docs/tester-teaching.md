# Tester teaching: testers suggest answers, the school approves them

Up to about 5 trusted testers can teach EDUBOT answers it doesn't know yet. **Nothing a tester
sends is ever shown to anyone until you approve it.**

## Before you start

- Testers may be students. **Get a teacher's OK first**, and remind every tester:
  - only send information the school has confirmed;
  - never send personal details (their own or anyone else's: names, phone numbers, ID numbers,
    marks, fee balances).
- Only the tester's **name** is saved with a suggestion, not their number.

## Switch it on (PC bot)

1. Open `.env.whatsapp` in Notepad and add (or change) these two lines:
   ```
   TEACHING_ENABLED=true
   TESTER_NUMBERS=+263771234567=Tendai, +263772345678=Mr Moyo
   ```
   Use international format (+263…), separate testers with commas. The name after `=` is
   optional and is what you'll see in the approval list.
2. Restart the bot: in the EDUBOT WhatsApp window press **Ctrl+C**, then `npm run whatsapp`.

**Testing period, everyone may teach:** use `TESTER_NUMBERS=all`. Anyone who messages the
bot can then suggest answers. Suggestions are labelled like `Tester 3fa9` (a short code, the
same for the same person; no number is stored). Still nothing is used until you approve it.
Change it to a list of numbers, or switch teaching off, before parents start using the bot.

It stays on until you switch it off: set `TEACHING_ENABLED=false` and restart.

## How a tester teaches

1. Ask the bot a question. Teaching works after ANY reply: "I don't have that", an answer that
   says something is "not yet available", or an answer that is wrong or incomplete.
2. Within 30 minutes, reply:
   ```
   teach: Yes, the school has a boys and girls football team.
   ```
3. The bot replies *"Thanks! I've sent your answer to the school for approval."*

If a tester gets a normal answer instead of "Thanks", the bot didn't recognise their number:
check it in `TESTER_NUMBERS`. (Some WhatsApp accounts hide their number from linked devices; if
the number is right and it still doesn't work, that's why.)

## Approve or reject (you, on the PC)

In a **second** PowerShell window in the EDUBOT folder (the bot can keep running):

```powershell
npm run suggestions
```

For each suggestion you see the question, the answer and the tester's name, then choose:

- **a** approve: pick the topic it belongs to, and press Enter to keep the suggested title,
  question, answer and keywords (or type a better one). It's checked like any other content,
  saved into `data/content/school-content.json`, and the bot uses it **straight away**.
  For the answer you see the **tester's words** and the **bot's words**: the same answer
  tidied into a full sentence (e.g. *"it's Mr T.Chiwetu"* → *"The principal of the main campus
  is Mr T. Chiwetu."*). Press Enter for the bot's words, **o** for the tester's words, or type
  your own. The bot's words never change names, numbers or dates; if no safe rule fits, they're
  just the tidied tester's words. (This is done with fixed rules, not AI.)
  If the bot **already answers** that question, you see that answer and choose: **e** add the
  new information to it (best: no duplicate answers), **n** make a separate answer, or **s** skip.
  If the existing answer says something is "not yet available", remove that sentence from the
  content file after adding, so it doesn't contradict itself.
- **r** reject: it's deleted.
- **s** skip: decide later. **q** quit.

To only look at the list: `npm run suggestions -- list`.

Only approve what the school has confirmed. You can fix wording while approving: you're
publishing it in the school's name. Undecided suggestions are deleted after 60 days.

Tip: also run `npm run unanswered` to see what parents asked that nobody has taught yet.

**Render:** approved answers are in the content file, so they reach the Render bot the next time
the code is pushed to GitHub.
