import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { initSentry } from './common/observability';
import { loadEnv } from './config/env';
import { loadSecrets } from './config/secrets';
import { WorkerModule } from './worker.module';

// Local dev reads apps/api/.env; prod has no .env (SSM). Real env vars win over the file.
if (existsSync('.env')) process.loadEnvFile();

async function main() {
  await loadSecrets();
  const env = loadEnv();
  initSentry(env, 'worker');
  const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(env), { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
}

void main();
