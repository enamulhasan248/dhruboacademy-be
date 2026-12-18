import { type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { Express } from 'express';
import { securityHeaders } from './common/security-headers';
import { validationPipe } from './common/validation';
import type { Env } from './config/env';

export const API_PREFIX = 'api/v1';

/** Everything main.ts and the API tests share, so tests run the real pipeline. */
export function configureApp(app: INestApplication, env: Env) {
  const http = app.getHttpAdapter().getInstance() as Express;
  http.set('trust proxy', env.TRUST_PROXY); // real client IP behind Caddy (number of proxy hops)
  http.disable('x-powered-by');
  (app as NestExpressApplication).useBodyParser('json', { limit: '1mb' }); // lesson bodies (Tiptap JSON)
  app.use(securityHeaders(env.WEB_ORIGIN));
  app.use(cookieParser());
  app.setGlobalPrefix(API_PREFIX, { exclude: ['healthz', 'readyz'] });
  app.useGlobalPipes(validationPipe);
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true });
  app.enableShutdownHooks();
}

export function openApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder().setTitle('Dhrubo Academy API').setVersion('1').addBearerAuth().build();
  return SwaggerModule.createDocument(app, config);
}
