# Stage D: ESMS ↔ EDUBOT end-to-end test (local, synthetic only)

Runs a local EDUBOT (simulator) against a **fresh copy of ESMS demo data**. It never touches a real
database, and the real-data switches stay off on both sides. Results: [docs/stage-d-report.md](../../docs/stage-d-report.md).

`E2E_DIR` must be an empty scratch folder **outside both repositories**. It holds the throwaway key,
both test databases, the logs, and a copy of the issued code that the privacy sweep uses. Delete it afterwards.

```bash
export E2E_DIR=/path/to/scratch/e2e
bash scripts/stage-d/make-keys.sh
bash scripts/stage-d/start-edubot.sh &          # EDUBOT on 127.0.0.1:3079, its own database in E2E_DIR
cd /c/dev/eduvest-school-system                  # the driver imports ESMS's own services
export PYTHONIOENCODING=utf-8 QT_QPA_PLATFORM=offscreen
D=/c/dev/EDUBOT/scripts/stage-d
python $D/driver.py setup s1 s2 s3 s4 s5
bash $D/guardians.sh hold --phone <demo number from $E2E_DIR/state.json> --by "Stage D"
python $D/driver.py s6_after_hold
bash $D/guardians.sh unhold --phone <same> --by "Stage D"
python $D/driver.py s6_after_unhold s10 s10_forced
bash $D/stop-edubot.sh;  python $D/driver.py failure_queue
bash $D/start-edubot.sh &;  python $D/driver.py failure_recover wrong_key
bash $D/stop-edubot.sh;  rm -f $E2E_DIR/edubot-e2e.db*;  bash $D/start-edubot.sh &
python $D/driver.py data_loss s7
# Two families (stop EDUBOT, delete $E2E_DIR/edubot-e2e.db*, start it again first):
python $D/two_families.py fam_setup fam_codes fam_views
bash $D/stop-edubot.sh
```

Notes:
- ESMS only accepts `https://` EDUBOT addresses. The driver gives ESMS `https://edubot.e2e.test/…`
  and a test-only network layer (`transport`) that forwards to the local `http://` EDUBOT. ESMS
  itself is not changed. Signatures cover the path, not the host, so they are unaffected.
- `s4` creates a synthetic term, subject and mark, and records a **placeholder** results rule
  (`E2E-TEST-PLACEHOLDER-NOT-SCHOOL-POLICY`) in the copy only. The school's rule (Q9) is still undecided.
- `stop-edubot.sh` stops only the process listening on port 3079.
