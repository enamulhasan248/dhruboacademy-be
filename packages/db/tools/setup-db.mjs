// Creates the database named in DATABASE_URL if missing (utf8mb4_unicode_ci, D-032), then applies
// prisma/migrations with `prisma migrate deploy` (never drops anything), then fixes the collation of the
// triggers/routines Prisma created (see fix-collation.mjs).
//   DATABASE_URL=mysql://root:root@127.0.0.1:3307/edtech node tools/setup-db.mjs
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import mysql from 'mysql2/promise';
import { fixCollation } from './fix-collation.mjs';

const raw = process.env.DATABASE_URL ?? 'mysql://root:root@127.0.0.1:3307/edtech';
const url = new URL(raw);
const dbName = url.pathname.replace(/^\//, '');
if (!/^[a-z0-9_]+$/.test(dbName)) throw new Error(`bad database name "${dbName}"`);
url.pathname = '/';
const conn = await mysql.createConnection({ uri: url.toString() });
await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
await conn.end();

const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], { stdio: 'inherit', env: { ...process.env, DATABASE_URL: raw } });
const fixed = await fixCollation(raw);
console.log(`collation: re-created ${fixed.routines} routines and ${fixed.triggers} triggers`);
