// Lab numbers and report numbers.
//
// Lab number:    YY-MMDD-NN, NN counting up each day (Houston time).
// Report number: one running number, continuing from the spreadsheet.
//
// Until an admin switches numbering live, jobs are practice jobs: their numbers
// come from separate sequences and are marked so they can never be mistaken
// for, or collide with, real ones.

export const LAB_TIME_ZONE = 'America/Chicago';

async function bump(db, key) {
  const { rows } = await db.query(
    `INSERT INTO counters (key, value) VALUES ($1, 1)
     ON CONFLICT (key) DO UPDATE SET value = counters.value + 1
     RETURNING value`,
    [key],
  );
  return Number(rows[0].value);
}

export async function isLive(db) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'numbering_live'");
  return rows[0]?.value === true;
}

// Must be called inside the transaction that inserts the job.
// The letter the lab puts on each testing job to tell the day's jobs apart on the
// floor. Same rotation as the spreadsheet: A to Z without I, O and X, then round again.
export const LAB_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'Y', 'Z'];

export async function issueNumbers(db, { withLetter = false } = {}) {
  const live = await isLive(db);
  const day = (await db.query('SELECT to_char(now() AT TIME ZONE $1, \'YY-MMDD\') AS d, (now() AT TIME ZONE $1)::date AS today', [LAB_TIME_ZONE])).rows[0];
  const seq = await bump(db, `${live ? 'lab' : 'lab-test'}:${day.d}`);
  const labNumber = `${live ? '' : 'TEST-'}${day.d}-${String(seq).padStart(2, '0')}`;
  let reportNumber;
  if (live) {
    const { rows } = await db.query("UPDATE counters SET value = value + 1 WHERE key = 'report' RETURNING value");
    if (!rows[0]) throw new Error('Report numbering has not been started.');
    reportNumber = String(rows[0].value);
  } else {
    reportNumber = `T${await bump(db, 'report-test')}`;
  }
  const letter = withLetter ? LAB_LETTERS[(await bump(db, live ? 'letter' : 'letter-test') - 1) % LAB_LETTERS.length] : '';
  return { labNumber, reportNumber, letter, isTest: !live, receivedOn: day.today };
}

export async function numberingState(db) {
  const live = await isLive(db);
  const { rows } = await db.query("SELECT value FROM counters WHERE key = 'report'");
  return { live, nextReportNumber: rows[0] ? Number(rows[0].value) + 1 : null };
}

// Switches to real numbers, or (once live) moves the next report number forward.
export async function setNextReportNumber(db, next, userId) {
  if (!Number.isInteger(next) || next < 1 || next > 99_999_999) return 'Enter the next report number as a whole number.';
  const state = await numberingState(db);
  if (state.live && next < state.nextReportNumber) {
    return `The next report number can only move forward (it is ${state.nextReportNumber} now).`;
  }
  const clash = await db.query('SELECT 1 FROM jobs WHERE NOT is_test AND report_number ~ \'^[0-9]+$\' AND report_number::bigint >= $1 LIMIT 1', [next]);
  if (clash.rowCount) return 'A job already has that report number or a higher one.';
  await db.query(
    `INSERT INTO counters (key, value) VALUES ('report', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [next - 1],
  );
  await db.query(
    `INSERT INTO settings (key, value, updated_by) VALUES ('numbering_live', 'true', $1)
     ON CONFLICT (key) DO UPDATE SET value = 'true', updated_by = $1, updated_at = now()`,
    [userId],
  );
  return null;
}
