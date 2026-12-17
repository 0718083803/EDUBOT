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

The content is **sample content**, so answers are made up. That's expected. We are testing whether
people can *find* things, not whether the facts are right.

## Tasks (give one at a time)

| # | Task | Success looks like |
|---|---|---|
| 1 | Start a chat with the school. | Sends any greeting; sees the menu |
| 2 | Find out how much school fees are. | Reaches the "Fee amounts" answer |
| 3 | Find out **when** the fees must be paid. | Reaches "Fee due dates" (not the amount) |
| 4 | Find out when next term starts. | Reaches "Term dates 2027" |
| 5 | Find the school office phone number. | Reaches the contact screen |
| 6 | Your child is sick today. Find out what to do. | Reaches "Reporting an absence" |
| 7 | Check your child's exam results. | Understands that this is "coming soon" and to contact the office |
| 8 | Ask any question of your own, in your own words. | Note the exact words and what happened |
| 9 | Find out what the school keeps about your messages. | Reaches "How to use & privacy" |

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
- Did they notice the **☰ Menu** button, or did they only type?
- Did they understand the ⚠️ SAMPLE warning?
- Did any typed question get a wrong or confusing answer? (Write down the exact words: they
  become new keywords in the content file.)
- Did "Did you mean…?" help or confuse them?
- Did anyone get stuck with no way back to the menu?

## Debrief questions (2 minutes)

1. What was the most confusing moment?
2. Would a parent who isn't comfortable with phones manage this? What would stop them?
3. Was anything missing that parents ask the office about often?

## After the sessions

- Add new keywords or FAQs for questions that failed (task 8 is the richest source).
- Fix any wording that caused hesitation.
- Record the findings before the Phase 3 review.
