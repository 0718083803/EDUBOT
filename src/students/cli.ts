import { parseArgs } from 'node:util';
import {
  addGuardian, addStudent, findGuardianId, findStudentId, holdAccess, issueGuardianCode, linkGuardian, listGuardians,
  restoreGuardian, revokeGuardian, unholdAccess, type Relationship,
} from './admin.js';

/**
 * Staff command for student services until the Phase 4 dashboard (approved plan D13):
 *   npm run guardians -- <command> [options] --by "Staff name"
 * Codes are shown ONCE on screen: give them to the parent in person, on paper or by phone call.
 */
const HELP = `Student services: staff commands (Phase 3)

  npm run guardians -- list
  npm run guardians -- add-guardian --phone +263771234567 --name "Mrs T Moyo" --by "Your name"
  npm run guardians -- add-student  --adm EV1234 --name "Tariro Moyo" --class "Form 2B" --by "Your name"
  npm run guardians -- link   --phone +263771234567 --adm EV1234 [--results] [--fees] [--attendance] [--relationship mother] --by "Your name"
  npm run guardians -- code   --phone +263771234567 --by "Your name"      (new 6-digit code, shown once)
  npm run guardians -- revoke --phone +263771234567 [--adm EV1234] --by "Your name"   (records from ESMS: places a hold)
  npm run guardians -- hold   --phone +263771234567 [--adm EV1234] --by "Your name"   (emergency stop; ESMS can't lift it)
  npm run guardians -- unhold --phone +263771234567 [--adm EV1234] --by "Your name"
  npm run guardians -- restore --phone +263771234567 --by "Your name"

Only give a code to the registered parent, in person, on paper or by a phone call you made.`;

const { default: dotenv } = await import('dotenv');
dotenv.config({ quiet: true });
const { loadConfig, realDataAllowed } = await import('../config.js');
const { openDatabase } = await import('../db/index.js');
const { runMigrations } = await import('../db/migrate.js');

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    phone: { type: 'string' }, name: { type: 'string' }, adm: { type: 'string' }, class: { type: 'string' },
    by: { type: 'string' }, relationship: { type: 'string' },
    results: { type: 'boolean' }, fees: { type: 'boolean' }, attendance: { type: 'boolean' },
  },
});
const command = positionals[0];
const cfg = loadConfig();
const db = openDatabase(cfg.DATABASE_PATH);
// While real data isn't allowed (no approval + security review), everything added here is made up (demo).
const demo = !realDataAllowed(cfg);
if (demo && (command === 'add-guardian' || command === 'add-student')) {
  console.log('Demo-only mode: this person is recorded as MADE UP (demo). Do not enter a real learner or parent.');
}
runMigrations(db);
const need = (v: string | undefined, flag: string) => {
  if (!v) throw new Error(`Missing --${flag}.\n\n${HELP}`);
  return v;
};
try {
  const by = values.by ?? '';
  switch (command) {
    case 'list': {
      const gs = listGuardians(db);
      if (gs.length === 0) console.log('No guardians registered yet.');
      for (const g of gs) {
        console.log(`${g.name}  (number ${g.phoneEnd}, ${g.status})`);
        for (const l of g.learners) {
          const can = [l.results && 'results', l.fees && 'fees', l.attendance && 'attendance'].filter(Boolean).join(', ') || 'nothing';
          console.log(`   ${l.admissionNo}  ${l.name}, ${l.className}: ${can}`);
        }
      }
      break;
    }
    case 'add-guardian':
      addGuardian(db, { phone: need(values.phone, 'phone'), name: need(values.name, 'name'), by, demo });
      console.log('Guardian added. Next: link them to a learner, then give them a code.');
      break;
    case 'add-student':
      addStudent(db, { admissionNo: need(values.adm, 'adm'), name: need(values.name, 'name'), className: need(values.class, 'class'), by, demo });
      console.log('Learner added.');
      break;
    case 'link':
      linkGuardian(db, {
        guardianId: findGuardianId(db, need(values.phone, 'phone')),
        studentId: findStudentId(db, need(values.adm, 'adm')),
        relationship: (values.relationship as Relationship | undefined) ?? 'guardian',
        results: values.results ?? false,
        fees: values.fees ?? false,
        attendance: values.attendance ?? false,
        by,
      });
      console.log('Linked. They can see only the record types you gave.');
      break;
    case 'code': {
      const code = issueGuardianCode(db, cfg.PHONE_HASH_SECRET, { guardianId: findGuardianId(db, need(values.phone, 'phone')), by });
      console.log(`\n   Verification code:  ${code}\n`);
      console.log('Give it ONLY to the registered parent (in person, on paper or by a call you made).');
      console.log('Valid 72 hours, 5 tries. Any earlier code is now cancelled. It is not stored and cannot be shown again.');
      break;
    }
    case 'revoke': {
      const guardianId = findGuardianId(db, need(values.phone, 'phone'));
      const done = revokeGuardian(db, { guardianId, ...(values.adm ? { studentId: findStudentId(db, values.adm) } : {}), by });
      if (done === 'held') console.log('This record comes from ESMS, so a HOLD was placed (ESMS can\'t lift it). Also change it in ESMS, then run "unhold" if needed.');
      else console.log(values.adm ? 'Access to that learner removed.' : 'All access removed for this guardian.');
      break;
    }
    case 'hold':
    case 'unhold': {
      const target = { guardianId: findGuardianId(db, need(values.phone, 'phone')), ...(values.adm ? { studentId: findStudentId(db, values.adm) } : {}), by };
      if (command === 'hold') {
        holdAccess(db, target);
        console.log(values.adm ? 'Hold placed on that learner for this guardian.' : 'Hold placed: this guardian sees nothing until it is lifted.');
      } else {
        console.log(unholdAccess(db, target) ? 'Hold lifted.' : 'There was no hold to lift.');
      }
      break;
    }
    case 'restore':
      restoreGuardian(db, { guardianId: findGuardianId(db, need(values.phone, 'phone')), by });
      console.log('Restored. Give them a new code to verify again.');
      break;
    default:
      console.log(HELP);
  }
} catch (err) {
  const msg = (err as Error).message;
  console.error(/UNIQUE constraint failed: guardians\.phone/.test(msg) ? 'A guardian with that number already exists.' : /UNIQUE constraint failed: students/.test(msg) ? 'A learner with that admission number already exists.' : msg);
  process.exitCode = 1;
} finally {
  db.close();
}
