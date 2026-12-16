// Prisma 7 configuration: the connection URL lives here, not in schema.prisma.
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DATABASE_URL ?? '',
    // `migrate dev` needs a scratch DB it may drop; the migration user needs
    // CREATE / DROP on it.
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
