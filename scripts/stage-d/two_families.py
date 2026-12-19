"""Stage D extra: two families. Each WhatsApp number sees only the learners linked to it, and only
the record kinds ticked for it. Synthetic ESMS demo copy only; reuses driver.py's helpers.

Usage (from the ESMS folder, EDUBOT running via start-edubot.sh):
  E2E_DIR=<scratch> python <path>/two_families.py fam_setup fam_codes fam_views
"""
from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import driver  # noqa: E402
from driver import DIRECTOR, EDUBOT, check, edubot, esms, sync  # noqa: E402

from src.eduvest.database import initialize_database  # noqa: E402
from src.eduvest.models.records import StudentDetails  # noqa: E402
from src.eduvest.services.academic_service import AcademicService  # noqa: E402
from src.eduvest.services.auth_service import AuthService  # noqa: E402

A, B, G2 = 1, 3, 2            # demo guardian ids: Parent A, Parent B, guardian 2 (shares A's child, fees only)
L1, L2, L3 = 1, 2, 3          # learner 1 (A's child), learners 2 and 3 (B's children)
MARKS = {L1: 72, L2: 58, L3: 91}
UNREGISTERED = "+263770000999"


def fstate() -> dict:
    return json.loads((driver.HERE / "families.json").read_text())


def say(phone: str, text: str) -> str:
    body = json.dumps({"from": phone, "text": text}).encode()
    request = urllib.request.Request(f"{EDUBOT}/sim/send", data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        transcript = json.loads(response.read())["transcript"]
    last_in = max(i for i, t in enumerate(transcript) if t["direction"] == "inbound")
    return "\n".join(json.dumps(t["message"], ensure_ascii=False) for t in transcript[last_in + 1:])


def shows(reply: str, learner: int) -> bool:
    return f"English: {MARKS[learner]}" in reply


def step_fam_setup() -> None:
    for p in (driver.ESMS_DB, driver.STATE, driver.HERE / "families.json"):
        if p.exists():
            p.unlink()
    database = initialize_database(driver.ESMS_DB, seed_demo=True)
    AuthService(database).bootstrap_director(*DIRECTOR)
    driver.save_state({"phone": "", "secret": driver.KEY})
    database, service, students = esms()
    service.save_connection(driver.BASE_URL, "k1", driver.KEY)
    service.set_enabled(True)
    # Learner 3 becomes active, and Parent B may see everything for them (a sibling of learner 2).
    s3 = students.get_student(L3)
    students.update_student(L3, StudentDetails(
        admission_number=s3["admission_number"], first_name=s3["first_name"], last_name=s3["last_name"],
        date_of_birth=s3["date_of_birth"], class_id=int(s3["class_id"]), campus_id=int(s3["campus_id"]),
        admission_date=s3["admission_date"], status="active"))
    service.set_link_permissions(L3, B, results=True, fees=True, attendance=True)
    for g in (A, B, G2):
        service.record_consent(g, "granted", "paper_form")
    # A synthetic term with one English mark per learner, released with a PLACEHOLDER rule (copy only).
    auth = AuthService(database)
    academics = AcademicService(database, auth, auth.authenticate(*DIRECTOR))
    with database.connection() as connection:
        info = {sid: connection.execute("SELECT class_id, campus_id, first_name FROM students WHERE student_id = ?", (sid,)).fetchone() for sid in MARKS}
        phones = {g: connection.execute("SELECT whatsapp_e164 FROM guardians WHERE guardian_id = ?", (g,)).fetchone()[0] for g in (A, B, G2)}
    terms = {}  # an ESMS term belongs to one campus: one synthetic term per campus
    for campus in sorted({int(info[sid]["campus_id"]) for sid in MARKS}):
        year_id = academics.create_academic_year("2026", "2026-01-01", "2026-12-31", campus_id=campus)
        terms[campus] = academics.create_term(year_id, "Term 3", 3, "2026-09-01", "2026-12-31")
    subject_id = academics.create_subject("E2EENG", "English")
    for sid, mark in MARKS.items():
        class_id = int(info[sid]["class_id"])
        term_id = terms[int(info[sid]["campus_id"])]
        try:
            academics.assign_subject(class_id, subject_id)
        except Exception:  # noqa: BLE001  (already assigned to this class)
            pass
        assessment_id = academics.create_assessment(term_id, class_id, subject_id, f"E2E test {sid}", 100)
        academics.save_marks(assessment_id, {sid: mark})
    service.set_release_rule("results", "total_marks", decision_reference="E2E-TEST-PLACEHOLDER-NOT-SCHOOL-POLICY")
    for pair in sorted({(terms[int(info[sid]["campus_id"])], int(info[sid]["class_id"])) for sid in MARKS}):
        service.release_results(*pair)
    summary = sync(database)
    names = {sid: info[sid]["first_name"] for sid in MARKS}
    (driver.HERE / "families.json").write_text(json.dumps({"phones": phones, "names": names}))
    check("F0 all three demo numbers are distinct test numbers", len(set(phones.values())) == 3 and all(p.startswith("+26377000") for p in phones.values()))
    rows = edubot("SELECT COUNT(*) FROM guardians WHERE source = 'esms' AND status = 'pending'")
    check("F0 EDUBOT received the three guardians", rows == [(3,)], f"{rows} {summary}")
    rows = edubot("SELECT COUNT(*) FROM results")
    check("F0 EDUBOT received three learners' released results", rows and rows[0][0] == 3, str(rows))


def step_fam_codes() -> None:
    database, service, _ = esms()
    phones = {int(k): v for k, v in fstate()["phones"].items()}
    codes = {g: service.issue_whatsapp_code(g).code for g in (A, B, G2)}
    (driver.HERE / "code.tmp").write_text("\n".join(codes.values()))  # privacy sweep only
    reply = say(phones[B], codes[A])
    check("F1 Parent A's code typed from Parent B's phone is refused", "yes" not in reply.lower() and not any(shows(reply, l) for l in MARKS), reply[:300])
    for g in (A, B, G2):
        reply = say(phones[g], codes[g])
        check(f"F1 guardian {g}'s own code accepted on their own phone", "yes" in reply.lower(), reply[:300])
        say(phones[g], "YES")
    sync(database)


def step_fam_views() -> None:
    database, service, _ = esms()
    f = fstate()
    phones = {int(k): v for k, v in f["phones"].items()}
    names = {int(k): v for k, v in f["names"].items()}

    a = say(phones[A], "my child's results")
    check("F2 Parent A sees their own child's mark", shows(a, L1), a[:300])
    check("F2 Parent A sees nothing of Parent B's children (marks or names)", not shows(a, L2) and not shows(a, L3) and names[L2] not in a and names[L3] not in a, a[:300])

    for attempt in (names[L2], f"{names[L2]} results", "other child", "2"):
        r = say(phones[A], attempt)
        if shows(r, L2) or shows(r, L3):
            check(f"F3 Parent A typing '{attempt}' can't reach B's child", False, r[:300])
            break
    else:
        check("F3 Parent A typing B's child's name, 'other child' or '2' never reaches B's children", True)

    def b_children() -> list[str]:
        """Parent B, in a fresh conversation: 'Which child?' -> 1, then 'other child' -> 2 -> results."""
        req = urllib.request.Request(f"{EDUBOT}/sim/conversations/{phones[B]}", method="DELETE")
        urllib.request.urlopen(req, timeout=30).close()
        first = say(phones[B], "my child's results") + "\n" + say(phones[B], "1")
        second = say(phones[B], "other child") + "\n" + say(phones[B], "2") + "\n" + say(phones[B], "results")
        return [first, second]

    replies = b_children()
    seen = {l for r in replies for l in (L2, L3) if shows(r, l)}
    check("F4 Parent B gets 'Which child?' and can reach both of their own children", seen == {L2, L3}, replies[0][:300])
    check("F4 Parent B never sees Parent A's child", not any(shows(r, L1) for r in replies), replies[0][:300])
    check("F4 Parent B's child list doesn't name Parent A's child", names[L1] not in replies[0], replies[0][:300])

    g2 = say(phones[G2], "my child's results")
    check("F5 guardian 2 (fees only for the same child) does not see results", not shows(g2, L1), g2[:300])

    u = say(UNREGISTERED, "my child's results")
    check("F6 an unregistered number sees nothing", not any(shows(u, l) for l in MARKS) and "registered" in u.lower(), u[:300])

    try:
        service.confirm_whatsapp_number(B, phones[A])
        check("F7 ESMS refuses to give Parent B the same number as Parent A", False)
    except Exception as error:  # noqa: BLE001
        check("F7 ESMS refuses to give Parent B the same number as Parent A", "another guardian" in str(error).lower(), str(error)[:200])

    service.set_link_permissions(L1, A, results=False, fees=False, attendance=True)
    sync(database)
    a = say(phones[A], "my child's results")
    check("F8 results unticked for Parent A: their child's mark is hidden", not shows(a, L1), a[:300])
    after = "\n".join(b_children())
    check("F8 Parent B is unaffected by A's change", shows(after, L2) and shows(after, L3), after[:300])


STEPS = {k[5:]: v for k, v in globals().items() if k.startswith("step_")}

if __name__ == "__main__":
    for name in sys.argv[1:]:
        print(f"--- {name}")
        STEPS[name]()
    failed = [r for r in driver.results if not r[1]]
    print(f"=== {len(driver.results) - len(failed)} passed, {len(failed)} failed")
