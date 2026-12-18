# Managing EDUBOT's school information

Everything the bot tells parents (topics, questions, answers and office contacts) lives in **one file**:

**`data/content/school-content.json`**

You change the bot by editing this file and then **publishing** it. Until the admin dashboard
arrives (Phase 4), that means editing the file in a text editor (VS Code or Notepad) and running two commands.

> `data/content/sample-content.json` holds made-up content that the automated tests use. Don't
> edit it to change what parents see.

---

## The safe routine (every change, every time)

1. **Edit** `data/content/school-content.json`.
2. **Preview:** this checks the file and lists exactly what would change, **without changing anything**:
   ```powershell
   npm run content:check
   ```
3. **Publish:**
   ```powershell
   npm run content:load
   ```
4. **Try it** in the simulator (`npm run dev`, then <http://localhost:3000/simulator.html>).
5. **Run the tests** (they check the real content too):
   ```powershell
   npm test
   ```
6. **Save a version** in git, so every change can be undone later:
   ```powershell
   git add data/content/school-content.json
   ```
   ```powershell
   git commit -m "Content: update Form 1 fees for 2027"
   ```

If the file has a mistake, steps 2 and 3 **refuse it**. They print the exact place
(e.g. `categories.2.faqs.0.title: Too big: expected string to have <=24 characters`) and change
nothing. Fix that line and run the step again.

### Reading the preview

| Symbol | Meaning |
|---|---|
| `+ FAQ fees-form1 (Form 1 fees (2027))` | will be **added** |
| `~ FAQ fees-form1 (…)` | will be **updated** |
| `- FAQ life-boarding (hidden)` | will be **hidden** from parents (removed from the file) |
| `↺ FAQ life-boarding (Boarding) restored` | was hidden, will come **back** |
| `~ setting office_phone` | contact details will change |

---

## How the file is organised

```jsonc
{
  "sample": false,                       // false = official school information
  "profile": {                           // the "Contact the office" screen
    "officePhone": "0773 862 048 (calls and WhatsApp)",
    "officeEmail": "eduvestlearning@gmail.com",
    "officeHours": "",                   // empty = not shown
    "schoolAddress": "…",
    "schoolWebsite": "…"
  },
  "categories": [                        // topics shown in the main menu, in this order
    {
      "slug": "fees",                    // permanent ID: lower-case, numbers, dashes
      "title": "Fees & payments",        // shown in the menu (max 24 characters)
      "description": "2027 fees, …",     // small text under the title (max 72)
      "faqs": [                          // questions in this topic, in this order
        {
          "slug": "fees-form1",          // permanent ID, unique in the whole file
          "title": "Form 1 fees (2027)", // list label (max 24)
          "question": "How much is Form 1 for 2027?",   // max 120
          "answer": "Form 1 (2027 intake):\n• Registration fee: $50 …", // max 880
          "keywords": ["form 1 fees", "how much is form 1"]   // help typed questions find it
        }
      ]
    }
  ]
}
```

Formatting inside answers:
- `\n` starts a new line, and `\n\n` leaves a blank line.
- `*text*` shows **bold** in WhatsApp.
- `•` makes a bullet point.
- Put `\"` around quoted words, e.g. `\"In Education We Invest\"`.

---

## Common tasks

### ✏️ Update (edit) an answer
Find the FAQ by its `slug` and change its `answer` (or `title`, `question`, `keywords`).
**Keep the `slug` the same**: that is how EDUBOT knows it is the same question.

```json
"answer": "Form 1 (2027 intake):\n• Registration fee: $60\n• Uniform set: $208\n• Tuition: $360 per term"
```
Preview → `~ FAQ fees-form1 (Form 1 fees (2027))` → publish.

### ➕ Add a new question
Copy an existing FAQ block inside the right topic, paste it after another one (mind the commas
between blocks), and give it a **new, unique slug**:

```json
{
  "slug": "fees-form2",
  "title": "Form 2 fees (2027)",
  "question": "How much is Form 2 for 2027?",
  "answer": "Form 2 (2027):\n• Tuition: $… per term",
  "keywords": ["form 2 fees", "how much is form 2", "fees for form 2"]
}
```
Preview → `+ FAQ fees-form2 (…)` → publish.

### ➕ Add a new topic
Add a new block to `categories` with its own `slug`, `title`, `description` and at least one FAQ.
The main menu shows up to 7 topics. Past 7, a "More topics…" option appears automatically.

### 🗑️ Delete (remove) a question or topic
Delete its whole block from the file (and any comma left dangling). Preview shows
`- FAQ … (hidden)`. Publish.

EDUBOT **hides** it rather than destroying it, so parents stop seeing it at once, and it can
come back. Removing a topic hides all of its questions too.

### ↩️ Bring something back
Put the block back with the **same slug** (git history has the old text: `git log -p data/content/school-content.json`).
Preview shows `↺ … restored`.

### ↕️ Change the order
Move blocks up or down in the file. Topics and questions appear in file order.

### 📞 Change contact details
Edit the `profile` section. Leave a field as `""` to hide it, e.g. office hours until they are confirmed.
The bot never shows a field that is empty.

### 🔁 Move a question to another topic
Cut the FAQ block and paste it into the other topic, keeping its slug.

---

## Making typed questions find the right answer

Parents often type instead of tapping. EDUBOT matches their words against each FAQ's
`keywords`, `title` and `question`:

- **Phrases beat single words.** `"how much is form 1"` is stronger than `"form"`.
- When two answers sound alike, give each its own phrases. Example: `fees-form1` has
  `"form 1 fees"` and `fees-other-forms` has `"form 3 fees"`, `"a level fees"`.
- If a question could mean several answers, the bot asks **"Did you mean…?"** instead of guessing.
  That's intended.
- Add the exact words parents use, from WhatsApp chats or the usability test.
- Avoid putting a very general word (e.g. `"results"`) on an unrelated answer.

EDUBOT also understands some words for you, in code (`src/bot/search.ts`), so you don't need to
add them as keywords:

- **Number words:** "form one" = "form 1"
- **Cost words:** cost, price, charges, tuition and amount all mean **fees**
- **Transport words:** bus, van, kombi and lift all mean **transport**
- **Location words:** address, located and directions all mean **location**
- **Start words:** start and begin mean **open** ("when does term start?")
- **"How much"** always counts as a question about **fees** or prices
- **Common misspellings:** feez, unifrom, adress, trasport…

When a question matches several answers about equally well, parents get a short numbered
question ("Which of these are you asking about? 1. … 2. …"). They reply with a number or a few
words. The option names come from each FAQ's `title`, so keep titles short and distinct:
"Form 1 fees (2027)" and "Primary fees (2027)", not "Fees" twice.

EDUBOT only answers, or offers choices, when the best match explains **more than half** of the
question's words. So "How much is a loaf of bread?" gets the honest "I don't have that" reply
instead of a list of school fees. If a real question gets that reply, add the parent's words as
keywords to the right FAQ.

After changing keywords, run `npm test`. The file `tests/school-content.test.ts` lists questions
and the answer each must reach. Add your own lines there for important questions.

---

## What must NOT go in this file

- **No learner or parent personal information**: no names of children, results, balances or
  ID numbers. Student records come in Phase 3, with verification.
- No staff personal phone numbers unless the school has agreed to publish them.
- No passwords, bank PINs or anything secret.
- No unconfirmed facts. If something is unknown, say so and give the school number
  (as the "Term dates & hours" answer does).

---

## Limits at a glance

| Field | Max characters |
|---|---|
| Topic `title` | 24 |
| Topic `description` | 72 |
| FAQ `title` | 24 |
| FAQ `question` | 120 |
| FAQ `answer` | 880 |
| `slug` | lower-case letters, numbers and `-` only; unique |

---

## Information still missing (from the knowledge base, section 9)

Ask the school administration for these. When they arrive, update the matching answers:

| Missing information | FAQ to update |
|---|---|
| Fees for Forms 2–6, A Level, exam (ZIMSEC) fees | `fees-other-forms` |
| 2027 term dates, opening day, school hours | `life-term-dates` |
| Office hours, best number for each campus | `profile.officeHours`, `campus-phones` |
| Payment methods (cash / EcoCash / bank, USD / ZiG), late-payment policy | `fees-how-to-pay` |
| Primary school top grade (Grade 6 or 7), exact address, documents to bring | `about-levels`, `about-primary`, `campus-primary`, `enrol-primary` |
| Subjects at O and A Level, Form 5 entry requirements | new FAQs in `about` or `enrolment` |
| Transport routes, pick-up points, fees | `life-transport` |
| Boarding (yes / no) | `life-boarding` |
| Clubs and sports offered, school rules, uniform shop location | `life-sport`, `uniform-price`, new FAQs |

## Finding out what to add: questions EDUBOT couldn't answer

When EDUBOT can't answer a question, it keeps the question for **30 days** so you can see what
parents ask about. It's stored **without the parent's phone number**, and numbers and email
addresses inside the question are removed first. Answered questions are never stored.

See the list (most asked first). For the WhatsApp bot running on this PC:

```powershell
npm run unanswered
```

For the test chat (simulator):

```powershell
npm run unanswered:test
```

Add a number for a shorter period, e.g. the last 7 days: `npm run unanswered -- 7`.

Then add the missing information to `data/content/school-content.json` (sections above), check it
with `npm run content:check`, and restart the bot. Only add information the school has
confirmed. If the answer is "we don't offer that", that's worth adding too.
