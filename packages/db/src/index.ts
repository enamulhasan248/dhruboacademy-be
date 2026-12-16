// Public entry of @shikhi/db: the generated Prisma client, the audit helper and a client factory.
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from './generated/prisma/client';

export * from './generated/prisma/client';
export * from './db/with-audit';

/** Prisma 7 talks to MySQL through the mariadb driver adapter. `url` = mysql://user:pass@host:port/db */
export function createPrismaClient(url: string, connectionLimit = 10): PrismaClient {
  const u = new URL(url);
  const adapter = new PrismaMariaDb({
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
    connectionLimit,
    timezone: 'Z', // DATETIME columns hold UTC (DB doc)
  });
  return new PrismaClient({ adapter });
}
