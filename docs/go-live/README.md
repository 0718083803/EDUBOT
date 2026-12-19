# Go-live pack: real student records on WhatsApp

**Status: DRAFT for the school.** Nothing here switches anything on. Real student and guardian data
stays off until every box in the checklist is ticked and the two references below exist.

EDUBOT shows real records only when **both** references are set:
- `STUDENT_DATA_APPROVAL_REF`: the school's written approval (document 1).
- `SECURITY_REVIEW_REF`: the signed security review (document 2).

ESMS also has its own switch: **WhatsApp (EDUBOT) → Settings → Real data allowed**, director only, with a reference.

## The documents
| # | Document | Who acts |
|---|---|---|
| 1 | [School approval letter](01-school-approval-letter.md) | An authorised school representative signs it |
| 2 | [Security review checklist](02-security-review-checklist.md) | A reviewer works through it; the school signs it off |
| 3 | [Stage P plan: permanent database](03-stage-p-plan.md) | You choose Q5 and approve; then it's built |
| 4 | [Consent form and code slip (drafts)](04-consent-form-and-code-slip.md) | The school approves or rewrites the wording |

## Go-live checklist, in order
- [ ] **Q5 chosen** and **Stage P built and tested** (records must survive restarts). Document 3.
- [ ] **Q9 answered:** how marks become one term result per subject, and any grading scale. Q1 (fees)
      and Q8 (attendance) too, if those will be shared at launch.
- [ ] **Q2 confirmed:** which staff roles may record numbers, set permissions, release, and issue codes.
- [ ] **Consent form and code slip** wording approved by the school. Document 4.
- [ ] **Official WhatsApp number live:** Meta business verification complete, and the number
      registered on the WhatsApp Business Platform (see [meta-setup.md](../meta-setup.md)).
      Records are never offered on the PC "linked" WhatsApp mode.
- [ ] **Security review** done, findings fixed, and the checklist signed. Document 2.
- [ ] **School approval letter** signed, naming the scope of the pilot. Document 1.
- [ ] **Pilot families:** consent forms signed, WhatsApp numbers confirmed in ESMS, permissions ticked.
- [ ] **Switch on:**
  1. Set both references on Render.
  2. Switch on real data in ESMS.
  3. Issue codes to the pilot families.
- [ ] **First week:** check the needs-attention list and the access log daily, and keep the emergency
      hold ready (`npm run guardians -- hold`).
- [ ] **Before real parents:** clear `TESTER_NUMBERS` on the live service.

## Already done (evidence)
- Stage A, A.1 (EDUBOT receiving side): [stage-a-audit.md](../stage-a-audit.md); 508 automated tests.
- Stage B (ESMS sending side): ESMS `docs/development/TESTING.md`; 378 tests.
- Stage D (both together, synthetic): [stage-d-report.md](../stage-d-report.md), including the two-families isolation test.
- A rehearsal with made-up learners: ESMS desktop app → EDUBOT simulator, over HTTPS.
