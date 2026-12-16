import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { configureApp, openApiDocument } from './bootstrap';
import { Logger } from 'nestjs-pino';
import { initSentry } from './common/observability';
import { loadEnv } from './config/env';
import { loadSecrets } from './config/secrets';

// Local dev reads apps/api/.env; prod has no .env (SSM). Real env vars win over the file.
if (existsSync('.env')) process.loadEnvFile();

async function main() {
  await loadSecrets(); // SSM Parameter Store in production (no-op without SSM_PATH)
  const env = loadEnv();
  initSentry(env, 'api');
  const app = await NestFactory.create(AppModule.forRoot(env), { rawBody: true, bufferLogs: true });
  app.useLogger(app.get(Logger));
  configureApp(app, env);
  if (env.API_DOCS) SwaggerModule.setup('api/docs', app, openApiDocument(app)); // internal only (Arch §12)
  await app.listen(env.PORT);
}

void main();
