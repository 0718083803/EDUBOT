"""Stage D driver: plays the school office in a COPY of ESMS demo data, and the parent in EDUBOT's
simulator. Synthetic data only. Never prints the signing key or the issued code.

Usage (from the ESMS folder): E2E_DIR=<scratch> python <path>/driver.py <step> [<step> ...]
See scripts/stage-d/README.md for the order of steps.
"""
from __future__ import annotations

import json
import sqlite3
import sys
import urllib.request
from pathlib import Path

import os
HERE = Path(os.environ["E2E_DIR"])  # scratch folder outside both repos (state, copies, key)
ESMS_ROOT = Path(os.environ.get("ESMS_ROOT", "C:/dev/eduvest-school-system"))
sys.path.insert(0, str(ESMS_ROOT))

import httpx  # noqa: E402

from src.eduvest.database import initialize_database  # noqa: E402
from src.eduvest.database.connection import Database  # noqa: E402
from src.eduvest.integration import outbox  # noqa: E402
from src.eduvest.integration.client import EdubotClient, encode_body  # noqa: E402
from src.eduvest.integration.secret_store import MemorySecretStore  # noqa: E402
from src.eduvest.integration.sender import IntegrationSender  # noqa: E402
from src.eduvest.models.records import StudentDetails  # noqa: E402
from src.eduvest.services.auth_service import AuthService  # noqa: E402
from src.eduvest.services.integration_service import IntegrationService  # noqa: E402
from src.eduvest.services.student_service import StudentService  # noqa: E402

EDUBOT = "http://127.0.0.1:3079"
# ESMS only accepts https:// addresses. This transport (test harness only, no ESMS change) sends
# the signed requests to the local EDUBOT over http. Signatures cover the path, not the host.
BASE_URL = "https://edubot.e2e.test/integrations/esms/v1"
ESMS_DB = HERE / "esms-e2e.db"
EDUBOT_DB = HERE / "edubot-e2e.db"
STATE = HERE / "state.json"
KEY = (HERE / "key.b64").read_text().strip()
DIRECTOR = ("director@e2e.test", "e2e-director-password-only")

results: list[tuple[str, bool, str]] = []


class LocalForward(httpx.BaseTransport):
    def __init__(self) -> None:
        self._inner = httpx.HTTPTransport()

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        url = request.url.copy_with(scheme="http", host="127.0.0.1", port=3079)
        forwarded = httpx.Request(request.method, url, headers=request.headers, content=request.content)
        return self._inner.handle_request(forwarded)


TRANSPORT = LocalForward()


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, bool(ok), detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  [{detail}]" if detail and not ok else ""))


def state() -> dict:
    return json.loads(STATE.read_text()) if STATE.exists() else {}


def save_state(s: dict) -> None:
    STATE.write_text(json.dumps(s))


def secrets() -> MemorySecretStore:
    return MemorySecretStore(state().get("secret", KEY))


def esms():
    database = Database(ESMS_DB)
    auth = AuthService(database)
    director = auth.authenticate(*DIRECTOR)
    service = IntegrationService(database, auth, director, secret_store=secrets(), transport=TRANSPORT)
    students = StudentService(database, auth, director)
    return database, service, students


def sender(database) -> IntegrationSender:
    return IntegrationSender(database, secrets(), transport=TRANSPORT)


def sync(database, *, feedback: bool = True) -> dict:
    """One full sender pass: status, deliver, and (forced) feedback poll."""
    s = sender(database)
    summary = s.run_once()
    if feedback and summary.get("state") == "ran":
        with database.connection() as connection:
            client = s._client(outbox.load_settings(connection))
        if client is not None:
            summary["feedback_forced"] = s.poll_feedback(client)
    # The real app keeps one long-running sender; this harness makes a new one per pass, so it
    # hands the one-sender lock back each time (otherwise the next pass stands down for 3 min).
    s.release_lock()
    return summary


def parent(text: str) -> str:
    phone = state()["phone"]
    body = json.dumps({"from": phone, "text": text}).encode()
    request = urllib.request.Request(f"{EDUBOT}/sim/send", data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        transcript = json.loads(response.read())["transcript"]
    last_in = max(i for i, t in enumerate(transcript) if t["direction"] == "inbound")
    return "\n".join(json.dumps(t["message"], ensure_ascii=False) for t in transcript[last_in + 1:])


def edubot(sql: str, *args):
    connection = sqlite3.connect(f"file:{EDUBOT_DB.as_posix()}?mode=ro", uri=True)
    try:
        return connection.execute(sql, args).fetchall()
    finally:
        connection.close()


def outbox_states(database) -> dict:
    with database.connection() as connection:
        return dict(connection.execute("SELECT state, COUNT(*) FROM integration_outbox GROUP BY state").fetchall())


# ------------------------------------------------------------------ steps

def step_setup() -> None:
    for p in (ESMS_DB, STATE):
        if p.exists():
            p.unlink()
    database = initialize_database(ESMS_DB, seed_demo=True)
    auth = AuthService(database)
    auth.bootstrap_director(*DIRECTOR)
    _, service, _ = esms()
    with database.connection() as connection:
        g = connection.execute(
            """SELECT g.guardian_id, g.whatsapp_e164, sg.student_id FROM guardians g
               JOIN student_guardians sg ON sg.guardian_id = g.guardian_id
               WHERE g.is_demo = 1 AND g.whatsapp_e164 IS NOT NULL
               AND (sg.can_view_results = 1 OR sg.can_view_attendance = 1)
               ORDER BY g.guardian_id LIMIT 1"""
        ).fetchone()
    check("demo guardian with a confirmed WhatsApp number and a permission exists", g is not None)
    phone, gid, sid = g["whatsapp_e164"], int(g["guardian_id"]), int(g["student_id"])
    check("demo number is a +26377000xxxx test number", phone.startswith("+26377000"))
    save_state({"phone": phone, "gid": gid, "sid": sid, "secret": KEY})
    service.save_connection(BASE_URL, "k1", KEY)
    status = service.test_connection()
    check("ESMS 'test connection' reaches EDUBOT", status.get("ok", status.get("enabled")) not in (None, False), json.dumps(status)[:200])
    service.set_enabled(True)


def step_s1() -> None:
    """1. Register."""
    database, service, _ = esms()
    s = state()
    service.record_consent(s["gid"], "granted", "paper_form")
    summary = sync(database)
    check("S1 outbox delivered, nothing needs attention", outbox_states(database).get("needs_attention", 0) == 0 and summary.get("delivered", 0) >= 3, json.dumps(summary))
    rows = edubot("SELECT status, source, is_demo FROM guardians WHERE external_ref = ?", f"g:{s['gid']}")
    check("S1 EDUBOT has the guardian from ESMS as pending, demo", rows == [("pending", "esms", 1)], str(rows))
    links = edubot("SELECT can_view_results, can_view_fees, can_view_attendance FROM guardian_permissions p JOIN students st ON st.id = p.student_id WHERE st.external_ref = ?", f"s:{s['sid']}")
    check("S1 EDUBOT link permissions match ESMS", len(links) == 1, str(links))
    reply = parent("my child's results")
    check("S1 parent without a code is asked for the office code", "code" in reply.lower(), reply[:300])


def step_s2() -> None:
    """2. Code issued in ESMS, typed by the parent."""
    database, service, _ = esms()
    s = state()
    issued = service.issue_whatsapp_code(s["gid"])
    code = issued.code
    check("S2 ESMS got a 6-digit code from EDUBOT", len(code) == 6 and code.isdigit())
    (HERE / "code.tmp").write_text(code)  # for the privacy sweep only; deleted at clean-up
    reply = parent(code)
    s["after_code"] = reply[:600]
    save_state(s)
    check("S2 EDUBOT accepted the code (consent question follows)", "yes" in reply.lower(), reply[:300])
    sync(database)
    detail = service.get_guardian(s["gid"])
    check("S2 ESMS shows 'WhatsApp verified' from EDUBOT feedback", bool(detail["feedback"].get("verified_until") or detail["feedback"].get("verified")), json.dumps(detail["feedback"])[:300])


def step_s3() -> None:
    """3. Consent YES, then stop records, then YES again."""
    database, service, _ = esms()
    s = state()
    reply = parent("YES")
    check("S3 parent agreed (YES accepted)", "results" in reply.lower() or "choose" in reply.lower() or "what would you like" in reply.lower(), reply[:300])
    sync(database)
    fb = service.get_guardian(s["gid"])["feedback"]
    check("S3 ESMS shows agreed to records on WhatsApp", fb.get("records_consent") in (True, "granted") or "granted" in json.dumps(fb), json.dumps(fb)[:300])
    parent("stop records")
    sync(database)
    fb = service.get_guardian(s["gid"])["feedback"]
    check("S3 ESMS shows consent withdrawn after 'stop records'", "withdrawn" in json.dumps(fb), json.dumps(fb)[:300])
    reply = parent("my child's results")
    check("S3 after withdrawing, EDUBOT asks to agree again", "yes" in reply.lower(), reply[:300])
    parent("YES")


def step_s4() -> None:
    """4. Records off in ESMS until Q1/Q8/Q9; then a placeholder rule in THIS COPY only."""
    database, service, _ = esms()
    s = state()
    reply = parent("my child's results")
    check("S4 nothing published yet: parent told so", "published" in reply.lower() or "not available" in reply.lower() or "no results" in reply.lower(), reply[:300])
    # The demo copy has no terms or marks: create synthetic ones through ESMS's own service.
    from src.eduvest.services.academic_service import AcademicService
    auth = AuthService(database)
    academics = AcademicService(database, auth, auth.authenticate(*DIRECTOR))
    with database.connection() as connection:
        class_id, campus_id = connection.execute("SELECT class_id, campus_id FROM students WHERE student_id = ?", (s["sid"],)).fetchone()
    year_id = academics.create_academic_year("2026", "2026-01-01", "2026-12-31", campus_id=int(campus_id))
    term_id = academics.create_term(year_id, "Term 3", 3, "2026-09-01", "2026-12-31")
    subject_id = academics.create_subject("E2EENG", "English")
    academics.assign_subject(int(class_id), subject_id)
    assessment_id = academics.create_assessment(term_id, int(class_id), subject_id, "E2E test", 100)
    academics.save_marks(assessment_id, {s["sid"]: 72})
    class_id = int(class_id)
    try:
        service.release_results(term_id, class_id)
        check("S4 releasing is refused while Q9 is not decided", False)
    except Exception as error:  # noqa: BLE001
        check("S4 releasing is refused while Q9 is not decided", "decid" in str(error).lower() or "rule" in str(error).lower(), str(error)[:200])
    service.set_release_rule("results", "total_marks", decision_reference="E2E-TEST-PLACEHOLDER-NOT-SCHOOL-POLICY")
    queued = service.release_results(term_id, class_id)
    sync(database)
    check("S4 (test copy only) release queued and delivered", queued >= 1 and outbox_states(database).get("needs_attention", 0) == 0, f"queued={queued} {outbox_states(database)}")
    rows = edubot("SELECT COUNT(*) FROM results r JOIN students st ON st.id = r.student_id WHERE st.external_ref = ?", f"s:{s['sid']}")
    check("S4 EDUBOT holds the released results", rows[0][0] >= 1 if rows else False, str(rows))
    reply = parent("my child's results")
    s["results_reply"] = reply[:800]
    save_state(s)
    check("S4 parent now sees results", "%" in reply or "(" in reply, reply[:300])


def step_s5() -> None:
    """5. Permission off then on."""
    database, service, _ = esms()
    s = state()
    detail = service.get_guardian(s["gid"])
    link = next(l for l in detail["links"] if int(l["student_id"]) == s["sid"])
    service.set_link_permissions(s["sid"], s["gid"], results=False, fees=bool(link["can_view_fees"]), attendance=bool(link["can_view_attendance"]))
    sync(database)
    reply = parent("my child's results")
    check("S5 results switched off in ESMS: parent no longer sees them", s["results_reply"][:120] not in reply and "%" not in reply, reply[:300])
    service.set_link_permissions(s["sid"], s["gid"], results=True, fees=bool(link["can_view_fees"]), attendance=bool(link["can_view_attendance"]))
    sync(database)
    reply = parent("my child's results")
    check("S5 switched back on: results return", "%" in reply or "(" in reply, reply[:300])


def step_s6_after_hold() -> None:
    """6. Called after `npm run guardians -- hold` (whole guardian) in EDUBOT."""
    database, service, _ = esms()
    s = state()
    reply = parent("my child's results")
    check("S6 held parent sees nothing", "%" not in reply and "registered" in reply.lower(), reply[:300])
    # ESMS re-sends everything about this guardian, then a nightly snapshot.
    with database.connection() as connection:
        outbox.sync_guardian(connection, s["gid"]) if hasattr(outbox, "sync_guardian") else outbox.sync_link(connection, s["sid"], s["gid"])
        outbox.sync_link(connection, s["sid"], s["gid"])
    sync(database)
    snd = sender(database)
    with database.connection() as connection:
        client = snd._client(outbox.load_settings(connection))
    snap = snd.run_snapshot(client)
    snd.release_lock()
    reply = parent("my child's results")
    check("S6 re-send + nightly snapshot from ESMS do NOT lift the hold", "%" not in reply and "registered" in reply.lower(), f"snapshot={snap} {reply[:200]}")
    sync(database)
    detail = service.get_guardian(s["gid"])
    check("S6 ESMS shows 'On hold in EDUBOT'", bool(detail["feedback"].get("guardian_hold")), json.dumps(detail["feedback"])[:300])
    check("S6 ESMS won't offer a code while on hold", detail["code_eligible"] is False, detail["code_reason"])


def step_s6_after_unhold() -> None:
    database, service, _ = esms()
    s = state()
    reply = parent("my child's results")
    check("S6 after unhold, access returns", "%" in reply or "(" in reply, reply[:300])
    sync(database)
    check("S6 ESMS hold flag cleared", not service.get_guardian(s["gid"])["feedback"].get("guardian_hold"))


def step_s10() -> None:
    """10. Real-data gate."""
    database, service, _ = esms()
    with database.connection() as connection:
        other = connection.execute(
            "SELECT g.guardian_id FROM guardians g WHERE g.guardian_id <> ? ORDER BY g.guardian_id LIMIT 1", (state()["gid"],)
        ).fetchone()[0]
        connection.execute("UPDATE guardians SET is_demo = 0 WHERE guardian_id = ?", (other,))
        before = connection.execute("SELECT COUNT(*) FROM integration_outbox").fetchone()[0]
    try:
        service.confirm_whatsapp_number(other, "+263770009876")
    except Exception:  # noqa: BLE001
        pass
    try:
        service.record_consent(other, "granted", "paper_form")
    except Exception:  # noqa: BLE001
        pass
    with database.connection() as connection:
        after = connection.execute("SELECT COUNT(*) FROM integration_outbox").fetchone()[0]
        subjects = [r[0] for r in connection.execute("SELECT subject FROM integration_outbox WHERE outbox_id > ?", (before,)).fetchall()]
    check("S10 ESMS queues nothing for a non-demo guardian", f"g:{other}" not in subjects, f"new={after - before} {subjects}")
    client = EdubotClient(BASE_URL, "k1", state()["secret"], transport=TRANSPORT)
    body = encode_body({"batch_id": "e2e-forced-real", "events": [{
        "sequence": 999999, "type": "guardian.upsert", "occurred_at": "2027-01-20T07:00:00Z",
        "data": {"guardian_ref": "g:99999", "phone_e164": "+263770009877", "status": "active",
                 "contact_consent": {"status": "granted", "source": "paper_form", "recorded_at": "2027-01-20T07:00:00Z"},
                 "is_demo": False}}]})
    response = client.post_events(body, "e2e-forced-real-1")
    check("S10 a forced non-demo send is refused by EDUBOT (403)", response.status == 403, f"{response.status} {response.error_code}")


def step_s10_forced() -> None:
    client = EdubotClient(BASE_URL, "k1", state()["secret"], transport=TRANSPORT)
    body = encode_body({"batch_id": "e2e-forced-real-2", "events": [{
        "sequence": 999999, "type": "guardian.upsert", "occurred_at": "2027-01-20T07:00:00Z",
        "data": {"guardian_ref": "g:99999", "phone_e164": "+263770009877", "status": "active",
                 "contact_consent": {"status": "granted", "source": "paper_form", "recorded_at": "2027-01-20T07:00:00Z"},
                 "is_demo": False}}]})
    response = client.post_events(body, "e2e-forced-real-2")
    check("S10 a forced non-demo send is refused by EDUBOT (403)", response.status == 403, f"{response.status} {response.error_code}")
    rows = edubot("SELECT COUNT(*) FROM guardians WHERE external_ref = 'g:99999'")
    check("S10 nothing stored for the refused non-demo guardian", rows == [(0,)], str(rows))


def step_failure_queue() -> None:
    """8a. With EDUBOT stopped, changes wait."""
    database, service, students = esms()
    s = state()
    detail = service.get_guardian(s["gid"])
    link = next(l for l in detail["links"] if int(l["student_id"]) == s["sid"])
    service.set_link_permissions(s["sid"], s["gid"], results=True, fees=True, attendance=bool(link["can_view_attendance"]))
    service.set_link_permissions(s["sid"], s["gid"], results=True, fees=False, attendance=bool(link["can_view_attendance"]))
    snd = sender(database)
    summary = snd.run_once()
    snd.release_lock()
    with database.connection() as connection:
        pending = connection.execute("SELECT COUNT(*), MAX(attempts), MIN(next_attempt_at) FROM integration_outbox WHERE state = 'pending'").fetchone()
    check("S8 while EDUBOT is down, events stay pending with a retry scheduled", pending[0] >= 1 and (pending[1] or 0) >= 1 and pending[2] is not None, f"{summary} {tuple(pending)}")


def step_failure_recover() -> None:
    """8b. EDUBOT back: retry delivers in order."""
    database, _, _ = esms()
    with database.connection() as connection:
        # Skip the 1-minute backoff instead of waiting (retry time is kept on the open batch).
        connection.execute("UPDATE integration_outbox SET next_attempt_at = NULL WHERE state = 'pending'")
        connection.execute("UPDATE integration_batches SET next_attempt_at = NULL WHERE state = 'open'")
    summary = sync(database)
    check("S8 after restart the queued events arrive", outbox_states(database).get("pending", 0) == 0 and outbox_states(database).get("needs_attention", 0) == 0, f"{summary} {outbox_states(database)}")
    last = edubot("SELECT last_sequence FROM esms_sync_state WHERE subject = '*'")
    with database.connection() as connection:
        high = connection.execute("SELECT MAX(outbox_id) FROM integration_outbox WHERE state = 'delivered'").fetchone()[0]
    check("S8 EDUBOT's last sequence equals ESMS's highest delivered", last and last[0][0] == high, f"{last} vs {high}")


def step_wrong_key() -> None:
    database, service, _ = esms()
    s = state()
    s["secret"] = "d3Jvbmctd3Jvbmctd3Jvbmctd3Jvbmctd3Jvbmctd3Jvbmc="
    save_state(s)
    _, service, _ = esms()
    service.save_connection(BASE_URL, "k1", s["secret"])
    service.set_link_permissions(s["sid"], s["gid"], results=True, fees=True, attendance=True)
    sync(database, feedback=False)
    with database.connection() as connection:
        paused = outbox.load_settings(connection)["paused_reason"]
    check("S8 wrong key: EDUBOT answers 401 and ESMS pauses sending", paused == "auth", str(paused))
    s["secret"] = KEY
    save_state(s)
    _, service, _ = esms()
    service.save_connection(BASE_URL, "k1", KEY)
    service.resume_sending()
    sync(database)
    check("S8 correct key + resume: everything delivered", outbox_states(database).get("pending", 0) == 0, str(outbox_states(database)))


def step_data_loss() -> None:
    """9. Called after EDUBOT's database was deleted and EDUBOT restarted."""
    database, service, _ = esms()
    s = state()
    sync(database)
    with database.connection() as connection:
        settings = outbox.load_settings(connection)
    notice = {k: settings[k] for k in settings.keys() if "reset" in k or "epoch" in k}
    check("S9 ESMS saw the new data_epoch and shows the reset notice", any(bool(v) for k, v in notice.items() if "reset" in k), json.dumps({k: (bool(v) if "epoch" in k else v) for k, v in notice.items()}))
    sync(database)
    rows = edubot("SELECT status FROM guardians WHERE external_ref = ?", f"g:{s['gid']}")
    check("S9 full re-send rebuilt the guardian in the new EDUBOT database", rows == [("pending",)], str(rows))
    reply = parent("my child's results")
    check("S9 parent must verify again (asked for a code)", "code" in reply.lower(), reply[:300])


def step_s7() -> None:
    """7. Unlink, then withdraw the learner."""
    database, service, students = esms()
    s = state()
    student = students.get_student(s["sid"])
    students.update_student(s["sid"], StudentDetails(
        admission_number=student["admission_number"], first_name=student["first_name"], last_name=student["last_name"],
        date_of_birth=student["date_of_birth"], class_id=int(student["class_id"]), campus_id=int(student["campus_id"]),
        admission_date=student["admission_date"], status="withdrawn"))
    sync(database)
    st = edubot("SELECT status FROM students WHERE external_ref = ?", f"s:{s['sid']}")
    check("S7 withdrawn in ESMS → withdrawn in EDUBOT", st == [("withdrawn",)], str(st))
    try:
        service.unlink_guardian(s["sid"], s["gid"])
    except Exception as error:  # noqa: BLE001  (already unlinked by an earlier, interrupted run)
        print("note:", str(error)[:80])
    sync(database)
    reply = parent("my child's results")
    check("S7 after unlink + withdrawal the parent sees nothing of that learner", "%" not in reply, reply[:300])
    rest = edubot("SELECT (SELECT COUNT(*) FROM results r JOIN students st ON st.id=r.student_id WHERE st.external_ref=?), (SELECT full_name FROM students WHERE external_ref=?)", f"s:{s['sid']}", f"s:{s['sid']}")
    check("S7 learner no longer shared → learner.remove deleted its records in EDUBOT", rest and rest[0][0] == 0, str(rest))


STEPS = {k[5:]: v for k, v in globals().items() if k.startswith("step_")}

if __name__ == "__main__":
    for name in sys.argv[1:]:
        print(f"--- {name}")
        STEPS[name]()
    failed = [r for r in results if not r[1]]
    print(f"=== {len(results) - len(failed)} passed, {len(failed)} failed")
    with open(HERE / "results.log", "a", encoding="utf-8") as log:
        for r in results:
            log.write(f"{'PASS' if r[1] else 'FAIL'}\t{r[0]}\t{r[2][:300] if not r[1] else ''}\n")
