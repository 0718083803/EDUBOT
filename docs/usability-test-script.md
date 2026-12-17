# EDUBOT usability test: script for school staff

**Goal:** find out whether a parent could use EDUBOT **without anyone explaining it**.
Run this with 3–5 staff members who were not involved in building EDUBOT, before Phase 3 starts.

## Setup (facilitator, 5 minutes)

1. Start the simulator: `npm run dev`, then open <http://localhost:3000/simulator.html>.
2. For each tester, use a different made-up number (`+263770000011`, `+263770000012`, …) and
   click **New conversation**.
3. Tell the tester only this:
   > "This is a test version of the school's WhatsApp assistant. Please try the tasks on this
   > sheet as if you were a parent. Think out loud. There are no wrong answers. We're testing the
   > bot, not you."
4. **Do not help, hint or explain.** If they are stuck for 2 minutes, note it and move to the next task.

EDUBOT now uses the school's real information. Testers should **type** their questions, as they
would on WhatsApp. Nobody needs to use a menu.

## Tasks (give one at a time)

| # | Task | Success looks like |
|---|---|---|
| 1 | Start a chat with the school. | Sends any greeting; gets the welcome text |
| 2 | Find out how much school fees are. | Gets a short "which fees?" question, answers it, gets the fees |
| 3 | Find out the Form 1 fees for 2027. | Gets the Form 1 fees answer directly |
| 4 | Now find out the primary school fees, **without starting again**. | Gets primary fees (e.g. by typing "and for primary?") |
| 5 | Find out how to enrol a child. | Reaches "How to enrol" |
| 6 | Find out where the school is. | Gets the campus addresses |
| 7 | Find out the 2027 term dates. | Is told honestly they aren't confirmed yet, with the school number |
| 8 | Check your child's exam results. | Understands that this is "coming soon" and to contact the office |
| 9 | Ask any question of your own, in your own words. | Note the exact words and what happened |

## Observation sheet (one per tester)

Tester role (e.g. teacher, bursar, receptionist): ________  Uses WhatsApp daily? Y / N

| Task | Completed? (Y / with difficulty / N) | Taps or typed? | Time | Where did they hesitate? What did they say? |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
| 6 | | | | |
| 7 | | | | |
| 8 | | | | |
| 9 | | | | |

**Things to watch for**
- Did they type naturally, or look for a menu?
- Did any typed question get a wrong or confusing answer? (Write down the exact words: they
  become new keywords in the content file.)
- When the bot asked "Which of these…?", did they understand they could type a number or words?
- Did anyone get stuck, or have to start again?

## Debrief questions (2 minutes)

1. What was the most confusing moment?
2. Would a parent who isn't comfortable with phones manage this? What would stop them?
3. Was anything missing that parents ask the office about often?

## After the sessions

- Add new keywords or FAQs for questions that failed (task 8 is the richest source).
- Fix any wording that caused hesitation.
- Record the findings before the Phase 3 review.
