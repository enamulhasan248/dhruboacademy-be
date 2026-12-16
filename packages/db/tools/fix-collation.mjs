// Re-creates triggers, procedures and functions that were stored with a connection collation other than
// utf8mb4_unicode_ci. `prisma migrate deploy` connects as utf8mb4_general_ci, so the string literals inside
// those bodies get general_ci and every comparison with a unicode_ci column fails with MySQL error 1267
// ("Illegal mix of collations"). Bodies are re-run unchanged; no table or row is touched.
//   DATABASE_URL=mysql://root:root@127.0.0.1:3307/edtech node tools/fix-collation.mjs
// Run it while the API is stopped: each object is missing for a moment while it is re-created.
import mysql from 'mysql2/promise';

const GOOD = 'utf8mb4_unicode_ci';

export async function fixCollation(uri) {
  const db = new URL(uri).pathname.replace(/^\//, '');
  const conn = await mysql.createConnection({ uri, charset: 'UTF8MB4_UNICODE_CI' });
  try {
    await conn.query(`SET NAMES utf8mb4 COLLATE ${GOOD}`);
    const [routines] = await conn.query(
      `SELECT ROUTINE_NAME name, ROUTINE_TYPE type, SQL_MODE mode FROM information_schema.ROUTINES
       WHERE ROUTINE_SCHEMA = ? AND COLLATION_CONNECTION <> ?`,
      [db, GOOD],
    );
    // Same table/timing/event triggers fire in ACTION_ORDER: re-create in that order to keep it.
    const [triggers] = await conn.query(
      `SELECT TRIGGER_NAME name, SQL_MODE mode FROM information_schema.TRIGGERS
       WHERE TRIGGER_SCHEMA = ? AND COLLATION_CONNECTION <> ?
       ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER`,
      [db, GOOD],
    );
    // Read every definition first, so nothing is dropped unless all of them could be read.
    for (const r of routines) {
      const [[row]] = await conn.query(`SHOW CREATE ${r.type} \`${r.name}\``);
      r.sql = row[r.type === 'PROCEDURE' ? 'Create Procedure' : 'Create Function'];
      if (!r.sql) throw new Error(`cannot read ${r.type} ${r.name} (missing privilege?)`);
    }
    for (const t of triggers) {
      const [[row]] = await conn.query(`SHOW CREATE TRIGGER \`${t.name}\``);
      t.sql = row['SQL Original Statement'];
      if (!t.sql) throw new Error(`cannot read TRIGGER ${t.name}`);
    }
    for (const r of routines) {
      await conn.query('SET SESSION sql_mode = ?', [r.mode]);
      await conn.query(`DROP ${r.type} \`${r.name}\``);
      await conn.query(r.sql);
    }
    for (const t of triggers) {
      await conn.query('SET SESSION sql_mode = ?', [t.mode]);
      await conn.query(`DROP TRIGGER \`${t.name}\``);
      await conn.query(t.sql);
    }
    const [[left]] = await conn.query(
      `SELECT (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND COLLATION_CONNECTION <> ?)
            + (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? AND COLLATION_CONNECTION <> ?) n`,
      [db, GOOD, db, GOOD],
    );
    if (Number(left.n)) throw new Error(`${left.n} objects still have the wrong collation`);
    return { routines: routines.length, triggers: triggers.length };
  } finally {
    await conn.end();
  }
}

if (process.argv[1]?.endsWith('fix-collation.mjs')) {
  const uri = process.env.DATABASE_URL ?? 'mysql://root:root@127.0.0.1:3307/edtech';
  const n = await fixCollation(uri);
  console.log(`re-created ${n.routines} routines and ${n.triggers} triggers as ${GOOD}`);
}
