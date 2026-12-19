# Plan: PDF report cards, generated comments and payment receipts on WhatsApp

**Status: approved 2026-12-19 ("Approve and build", including `pdfkit`); built 2026-12-19.**
Built: ESMS report rules screen, report fields, surname and receipt events; contract v1.3; EDUBOT migration 009,
PDF drawing (src/documents/), document sending on the PC (linked) connection and the simulator (Meta: later),
and the "pdf" / "receipts" replies after a record is shown. The school's grade bands, pass mark and comment
wording are NOT entered: until a director saves them in ESMS, grades and comments stay blank.
Added 2026-12-19 at the owner's request: a class teacher's **comment bank** (several comments per average band,
one picked per learner and term, `{name}` filled in by EDUBOT; migration 010 allows 400 characters). Drafts to
paste into ESMS: report-card/report-rules-draft.txt (bands) and report-card/comment-bank-draft.txt (from the
school's comment lists). They need the school's approval before real parents get them.

**Decided by the project owner (2026-12-19):**
- **Layout:** the report-card layout is approved: [report-card/EduVest-report-template.pdf](report-card/EduVest-report-template.pdf).
- **Office number:** the official number is **0773 862 048**. It's in the template header, and the bot already uses it.
- **Comments:** they are **generated**, not typed by teachers:
  - each subject's comment comes from the learner's mark in that subject;
  - the class teacher's comment comes from the average of all the learner's marks.
- **Receipts:** a parent asking about fees can also get the receipt ESMS made after a payment.

## How it works
1. **ESMS works out the report** when results are released, so the school's own system holds the rules:
   - each subject's mark and possible mark, percentage, grade and generated comment;
   - the average, subjects passed out of total, and the class teacher's generated comment.
2. **ESMS sends it to EDUBOT** with the release, as now, plus the extra fields.
3. **EDUBOT draws the PDF** in the approved layout, **only when a verified parent asks**, after the same access
   checks as today. It's sent as a WhatsApp document and **never saved**. The text reply stays as well.
4. **Receipts:**
   - ESMS sends each receipt's details when a payment is recorded, and takes the receipt back if the payment is reversed.
   - When a parent asks about fees, the bot shows the balance and offers *"Send my receipts"*: the latest receipts as PDFs.
   - "Recorded by" (the staff name) is left off.

## The school's rules (set once by the director in ESMS; **needs the school's written approval**)
| Rule | Example to replace with the school's own |
|---|---|
| Grade bands | 70–100 A, 60–69 B, 50–59 C, … |
| Pass mark | 50% |
| Subject comment per band | 70+: "Excellent work, keep it up." 50–59: "Fair attempt; aim higher." |
| Class teacher's comment per average band | 70+: "A commendable effort…" |
| Report title | which assessments make a "Mid-term" and which an "End of term" report |
| Principal's comment | blank on the WhatsApp copy, or generated from the average like the class teacher's |

Until the director enters approved rules, the grade, comments and "subjects passed" stay **blank** on the PDF.
Nothing is invented. The examples above are placeholders only.
**The stamp box stays empty on the WhatsApp copy**, with "Sent through EDUBOT on [date]" under it, so a copied
PDF can't carry a real-looking stamp.

## Changes
**ESMS**
- Director screen for the rules above, with their decision reference, like Q1, Q8 and Q9.
- Results release adds mark, possible mark, grade and comments per subject; average, passed count and general
  comment per learner. Withdrawals work as now.
- Receipt events: `receipt.issued` / `receipt.withdraw` with:
  - receipt number, date, term and fee items with amounts;
  - amount received, payment method, payment reference and balance after.
- Learner events add the **surname**, so the report shows the full name. EDUBOT has only the first name today.
- Tests in ESMS's suite.

**Contract v1.3** (both sides): the new fields and receipt events, and documentation.

**EDUBOT**
- Stores the new fields. Migration 009: receipt records, and report fields on results.
- **PDF drawing:** the approved layout, drawn with **`pdfkit`**, a widely used PDF library. This adds a **new
  dependency, which needs your OK**.
- **Sending documents:**
  - on the PC mode (linked) first, for the trial;
  - Meta later: Meta keeps uploaded media for a short time, noted in the privacy text.
- **Bot flow:**
  - results reply → *"Send as PDF"*;
  - fees reply → *"Send my receipts"*.
  - Both are re-checked with `canView` on every request.
- Logs hold outcomes only, never names, marks or receipt numbers.
- **Tests:**
  - a PDF is made only for the asking parent's own child;
  - withdrawn results and reversed receipts are never sent;
  - no PDF is ever written to disk;
  - logging stays private;
  - the full suite passes.

## Order of work
1. ESMS rules screen, report fields, receipt events and surname (with tests).
2. Contract v1.3.
3. EDUBOT storage, PDF drawing, document sending and bot flow (with tests).
4. A trial-copy run: you enter marks, release them and record a payment; a tester gets both PDFs on WhatsApp.

## Not in this plan
Real families' data (still needs the signed letter and the security review), Meta publishing, Stage P.
