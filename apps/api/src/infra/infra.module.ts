import { Global, Module, type DynamicModule } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { LoggerModule } from 'nestjs-pino';
import { loggerParams } from '../common/observability';
import { CourseAccessService } from '../common/auth/course-access.service';
import { ENV, type Env } from '../config/env';
import { PrismaService } from './prisma.service';
import { RedisService } from './redis';

/** Env, Prisma, Redis and JWT signing for both processes. Tests pass their own env. */
@Global()
@Module({})
export class InfraModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: InfraModule,
      imports: [LoggerModule.forRoot(loggerParams(env)), JwtModule.register({ global: true, secret: env.JWT_ACCESS_SECRET, signOptions: { expiresIn: env.JWT_ACCESS_TTL_SECONDS } })],
      providers: [{ provide: ENV, useValue: env }, PrismaService, RedisService, CourseAccessService],
      exports: [ENV, PrismaService, RedisService, CourseAccessService],
    };
  }
}

/** ioredis / BullMQ connection options from a redis:// URL. */
export function redisOptions(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: Number(u.pathname.replace('/', '') || 0),
    maxRetriesPerRequest: null, // BullMQ requirement
  };
}
