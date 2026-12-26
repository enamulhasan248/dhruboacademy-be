// Builds edtech_api_test from the same three SQL sources as the DB suite, flushes Redis db 15, creates the bucket.
// Set API_TEST_REUSE_DB=1 to skip the rebuild (fast reruns; tests create their own rows).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Redis from 'ioredis';
import './env';
import { loadEnv } from '../src/config/env';
import { S3ObjectStorage } from '../src/ports/object-storage';

export default async function globalSetup() {
  const env = loadEnv();
  const dbDir = join(__dirname, '..', '..', '..', 'packages', 'db');
  if (process.env.API_TEST_REUSE_DB !== '1') {
    const tmp = join(dbDir, '.tmp');
    mkdirSync(tmp, { recursive: true });
    const prismaCli = require.resolve('prisma/build/index.js', { paths: [dbDir] });
    const init = execFileSync(process.execPath, [prismaCli, 'migrate', 'diff', '--from-empty', '--to-schema', 'prisma/schema.prisma', '--script'], {
      cwd: dbDir,
      encoding: 'utf8',
    });
    writeFileSync(join(tmp, '000_init_api.sql'), init);
    execFileSync(process.execPath, ['tools/apply-sql.mjs', '.tmp/000_init_api.sql', 'prisma/sql/001_rules.sql', 'prisma/sql/002_audit_triggers.sql', 'prisma/sql/003_new_items.sql', 'prisma/sql/004_site_pages.sql', 'prisma/sql/005_client_updates.sql', 'prisma/sql/006_menu_permissions.sql', 'prisma/sql/007_home_page.sql', 'prisma/sql/008_staff_view.sql', 'prisma/sql/009_pricing_access.sql', 'prisma/sql/010_bkash_payments.sql', 'prisma/sql/011_home_page_access.sql'], {
      cwd: dbDir,
      env: { ...process.env, TEST_DATABASE_URL: env.DATABASE_URL },
      stdio: 'inherit',
    });
  }
  const redis = new Redis(env.REDIS_URL);
  await redis.flushdb();
  redis.disconnect();
  await new S3ObjectStorage(env).ensureBucket();
}
