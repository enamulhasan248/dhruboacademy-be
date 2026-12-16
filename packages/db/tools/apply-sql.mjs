// Recreates the test database and applies SQL files in order.
//   node tools/apply-sql.mjs file1.sql file2.sql …
// Files are sent as multi-statement batches, the same way Prisma applies a
// migration, so trigger bodies need no DELIMITER.
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';

const url = new URL(process.env.TEST_DATABASE_URL ?? 'mysql://root:root@127.0.0.1:3307/edtech_test');
const dbName = url.pathname.replace(/^\//, '');
if (!/^[a-z0-9_]+_test$/.test(dbName)) {
  console.error(`refusing to recreate "${dbName}": test database names must end in _test`);
  process.exit(1);
}
url.pathname = '/';
const conn = await mysql.createConnection({ uri: url.toString(), multipleStatements: true });
await conn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
await conn.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
await conn.query(`USE \`${dbName}\``);
await conn.query("SET time_zone = '+00:00'");
for (const file of process.argv.slice(2)) {
  process.stdout.write(`applying ${file} … `);
  try {
    await conn.query(readFileSync(file, 'utf8'));
    console.log('ok');
  } catch (e) {
    console.log('FAILED');
    console.error(`${e.code ?? ''} ${e.message}`);
    process.exit(1);
  }
}
await conn.end();
