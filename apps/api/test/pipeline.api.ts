import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { withAudit } from '@shikhi/db';
import { IsEmail, IsNotEmpty, MinLength } from 'class-validator';
import { CourseRole, Public, Roles } from '../src/common/auth/decorators';
import { Ctx, type RequestCtx } from '../src/common/request-context';
import { PrismaService } from '../src/infra/prisma.service';
import { createTestApp, expectMatrix, personas, type TestApp } from './helpers';

class DemoDto {
  @IsEmail() email: string;
  @IsNotEmpty() @MinLength(10) password: string;
}

/** Test-only routes that exercise each pipeline step (Arch §4). */
@Controller('test')
class PipelineTestController {
  constructor(private readonly prisma: PrismaService) {}
  @Public() @Get('public') pub(@Ctx() ctx: RequestCtx) {
    return { userId: ctx.userId, locale: ctx.locale, requestId: ctx.requestId };
  }
  @Get('me') me(@Ctx() ctx: RequestCtx) {
    return { userId: ctx.userId };
  }
  @Roles('PLATFORM_ADMIN') @Get('admin') admin() {
    return { ok: true };
  }
  @CourseRole('TEACHER') @Get('courses/:courseId/teach') teach(@Param('courseId') id: string) {
    return { id };
  }
  @CourseRole('COURSE_ADMIN') @Get('courses/:courseId/manage') manage(@Param('courseId') id: string) {
    return { id };
  }
  @Public() @Post('validate') validate(@Body() dto: DemoDto) {
    return dto;
  }
  @Get('db-error') async dbError(@Ctx() ctx: RequestCtx) {
    // Trigger rule: price 1–9 BDT is refused (PRICE_BELOW_GATEWAY_MIN).
    await withAudit(this.prisma.db, ctx, (tx) =>
      tx.course.create({ data: { slug: `x-${Date.now()}`, title: 'x', language: 'en', price: 5, courseAdminId: ctx.userId!, createdById: ctx.userId! } }),
    );
  }
  @Public() @Throttle({ default: { limit: 2, ttl: 60_000 } }) @Get('throttled') throttled() {
    return { ok: true };
  }
}

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
beforeAll(async () => {
  t = await createTestApp({ controllers: [PipelineTestController] });
  p = await personas(t);
});
afterAll(() => t.close());

describe('request context', () => {
  it('echoes a safe x-request-id, else makes one; locale is always English', async () => {
    const r1 = await t.http().get('/api/v1/test/public').set('x-request-id', 'req-12345678').set('accept-language', 'bn-BD,bn;q=0.9');
    expect(r1.headers['x-request-id']).toBe('req-12345678');
    expect(r1.body).toMatchObject({ requestId: 'req-12345678', locale: 'en', userId: null });
    const r2 = await t.http().get('/api/v1/test/public').set('x-request-id', 'bad id with spaces');
    expect(r2.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(r2.body.locale).toBe('en');
  });
});

describe('errors', () => {
  it('uses { code, message, requestId } for unknown routes', async () => {
    const r = await t.http().get('/api/v1/nope');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ code: 'NOT_FOUND', message: expect.any(String), requestId: r.headers['x-request-id'] });
  });

  it('maps a DB SIGNAL to its code and status', async () => {
    const r = await t.http().get('/api/v1/test/db-error').set('authorization', `Bearer ${p.token('COURSE_ADMIN')}`);
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'PRICE_BELOW_GATEWAY_MIN', message: 'price must be 0 or at least the gateway minimum' });
  });
});

describe('auth + roles', () => {
  it('401 without or with a bad token; a public route accepts both', async () => {
    expect((await t.http().get('/api/v1/test/me')).body.code).toBe('UNAUTHORIZED');
    expect((await t.http().get('/api/v1/test/me').set('authorization', 'Bearer nope')).status).toBe(401);
    expect((await t.http().get('/api/v1/test/public').set('authorization', 'Bearer nope')).status).toBe(200);
    const me = await t.http().get('/api/v1/test/me').set('authorization', `Bearer ${p.token('STUDENT')}`);
    expect(me.body.userId).toBe(p.users.STUDENT.id);
  });

  it('platform role matrix: misses answer 404', () =>
    expectMatrix(t, p.token, 'get', '/api/v1/test/admin', {
      anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 404, COURSE_ADMIN: 404, PLATFORM_ADMIN: 200,
    }));

  it('course teacher matrix', () =>
    expectMatrix(t, p.token, 'get', `/api/v1/test/courses/${p.course.id}/teach`, {
      anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 200, COURSE_ADMIN: 200, PLATFORM_ADMIN: 200,
    }));

  it('course admin matrix', () =>
    expectMatrix(t, p.token, 'get', `/api/v1/test/courses/${p.course.id}/manage`, {
      anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 404, COURSE_ADMIN: 200, PLATFORM_ADMIN: 200,
    }));

  it('unknown course is 404 even for a platform admin', async () => {
    const r = await t.http().get('/api/v1/test/courses/00000000-0000-7000-8000-000000000000/teach').set('authorization', `Bearer ${p.token('PLATFORM_ADMIN')}`);
    expect(r.status).toBe(404);
  });
});

describe('validation', () => {
  it('422 with field codes; unknown fields are refused', async () => {
    const r = await t.http().post('/api/v1/test/validate').send({ email: 'x', password: 'short', status: 'PAID' });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'VALIDATION_FAILED', details: { fields: { email: 'INVALID', password: 'TOO_SHORT', status: 'NOT_ALLOWED' } } });
  });

  it('malformed JSON is VALIDATION_FAILED', async () => {
    const r = await t.http().post('/api/v1/test/validate').set('content-type', 'application/json').send('{"email":');
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('VALIDATION_FAILED');
  });

  it('accepts a valid body', async () => {
    const r = await t.http().post('/api/v1/test/validate').send({ email: 'a@b.bd', password: 'long-enough-1' });
    expect(r.status).toBe(201);
  });
});

describe('throttler', () => {
  it('429 RATE_LIMITED past the route limit (Redis counters)', async () => {
    const res = [];
    for (let i = 0; i < 3; i++) res.push(await t.http().get('/api/v1/test/throttled'));
    expect(res.map((r) => r.status)).toEqual([200, 200, 429]);
    expect(res[2].body).toMatchObject({ code: 'RATE_LIMITED', details: { retryAfterSeconds: expect.any(Number) } });
  });
});
