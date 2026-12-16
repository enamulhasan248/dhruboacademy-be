// Writes openapi.json (DoD: spec regenerated and compared with api-contract.md). Run: pnpm build && pnpm openapi
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { writeFileSync } from 'node:fs';
import { AppModule } from './app.module';
import { configureApp, openApiDocument } from './bootstrap';
import { loadEnv } from './config/env';

async function main() {
  const env = loadEnv();
  const app = await NestFactory.create(AppModule.forRoot(env), { logger: false, rawBody: true });
  configureApp(app, env);
  writeFileSync('openapi.json', JSON.stringify(openApiDocument(app), null, 2) + '\n');
  await app.close();
}

void main();
