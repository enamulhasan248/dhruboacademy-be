import type { INestApplication, Type } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { withAudit, withSystem, type PrismaClient } from '@shikhi/db';
import { ALL_PERMISSIONS } from '@shikhi/shared';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import type { AuthUser } from '../src/common/request-context';
import { loadEnv } from '../src/config/env';
import { PrismaService } from '../src/infra/prisma.service';
import { RedisService } from '../src/infra/redis';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaClient;
  http: () => ReturnType<typeof request>;
  tokenFor: (user: { id: string; role: AuthUser['role'] }) => string;
  close: () => Promise<void>;
}

/** The real AppModule + pipeline (configureApp), optionally with test-only controllers. */
export async function createTestApp(o: { controllers?: Type[]; imports?: Type[] } = {}): Promise<TestApp> {
  const env = loadEnv();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot(env, o.imports ?? [])],
    controllers: o.controllers ?? [],
  }).compile();
  const app = moduleRef.createNestApplication({ logger: ['error'], rawBody: true });
  configureApp(app, env);
  await app.init();
  // The gateway is off until someone switches it on (D-059); most payment tests go through the stub.
  await setPaymentMethods(app.get(PrismaService).db, { sslcommerz: true });
  const jwt = app.get(JwtService);
  return {
    app,
    prisma: app.get(PrismaService).db,
    http: () => request(app.getHttpServer()),
    tokenFor: (u) => jwt.sign({ sub: u.id, role: u.role, sid: randomUUID() }),
    close: () => app.close(),
  };
}

/** Writes the row behind the Payment methods page; whatever `value` leaves out is off. */
export const setPaymentMethods = (prisma: PrismaClient, value: { sslcommerz?: boolean; bkash?: object }) =>
  withSystem(prisma, 'test-fixture', (tx) => tx.platformSetting.upsert({ where: { key: 'payment_methods' }, create: { key: 'payment_methods', value }, update: { value } }));

const tag = () => randomUUID().slice(0, 8);

export async function createUser(prisma: PrismaClient, role: AuthUser['role'] = 'STUDENT', extra: Record<string, unknown> = {}) {
  return withSystem(prisma, 'test-fixture', (tx) =>
    tx.user.create({
      data: {
        email: `${role.toLowerCase()}-${tag()}@test.bd`,
        fullName: `Test ${role}`,
        passwordHash: 'x',
        role,
        emailVerifiedAt: new Date(),
        // Staff get every permission of their area (real teachers start without pricing, D-057).
        ...(role !== 'STUDENT' && { permissions: ALL_PERMISSIONS[role === 'TEACHER' ? 'studio' : 'admin'], permissionsFrom: 1 }),
        ...extra,
      },
    }),
  );
}

/** A DRAFT course; the trigger makes the admin its first teacher. */
export async function createCourse(prisma: PrismaClient, adminId: string) {
  return withSystem(prisma, 'test-fixture', (tx) =>
    tx.course.create({ data: { slug: `course-${tag()}`, title: 'Test course', language: 'en', price: 1000, courseAdminId: adminId, createdById: adminId } }),
  );
}

export async function addTeacher(prisma: PrismaClient, courseId: string, userId: string, by: string) {
  return withSystem(prisma, 'test-fixture', (tx) => tx.courseTeacher.create({ data: { courseId, userId, addedById: by } }));
}

export type Persona = 'anon' | 'STUDENT' | 'TEACHER' | 'COURSE_TEACHER' | 'COURSE_ADMIN' | 'PLATFORM_ADMIN';
export const PERSONAS: Persona[] = ['anon', 'STUDENT', 'TEACHER', 'COURSE_TEACHER', 'COURSE_ADMIN', 'PLATFORM_ADMIN'];

/** One user per persona around one course: TEACHER teaches nothing, COURSE_TEACHER teaches the course. */
export async function personas(t: TestApp) {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const courseAdmin = await createUser(t.prisma, 'TEACHER');
  const courseTeacher = await createUser(t.prisma, 'TEACHER');
  const teacher = await createUser(t.prisma, 'TEACHER');
  const student = await createUser(t.prisma, 'STUDENT');
  const course = await createCourse(t.prisma, courseAdmin.id);
  await addTeacher(t.prisma, course.id, courseTeacher.id, courseAdmin.id);
  const users = { STUDENT: student, TEACHER: teacher, COURSE_TEACHER: courseTeacher, COURSE_ADMIN: courseAdmin, PLATFORM_ADMIN: admin };
  const token = (p: Persona) => (p === 'anon' ? undefined : t.tokenFor(users[p]));
  return { course, users, token };
}

/** Role × route matrix: asserts the status each persona gets. */
export async function expectMatrix(
  t: TestApp,
  token: (p: Persona) => string | undefined,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  path: string,
  expected: Record<Persona, number>,
  body?: object,
) {
  const got: Partial<Record<Persona, number>> = {};
  for (const p of PERSONAS) {
    let req = t.http()[method](path);
    const tk = token(p);
    if (tk) req = req.set('authorization', `Bearer ${tk}`);
    got[p] = (await (body ? req.send(body) : req)).status;
  }
  expect(got).toEqual(expected);
}

/** All test requests share 127.0.0.1, so clear rate-limit counters between tests. */
export async function resetRateLimits(t: TestApp) {
  const redis = t.app.get(RedisService).client;
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
}

/** The refresh cookie value from a response, or undefined. */
export function refreshCookie(res: { headers: Record<string, unknown> }) {
  const raw = ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []);
  const c = raw.find((h) => h.startsWith('shikhi_rt='));
  return c ? { value: decodeURIComponent(c.split(';')[0].slice('shikhi_rt='.length)), header: c } : undefined;
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Manual grant (A-04 path), the simplest way to enroll a student in tests. */
export function grantAccess(prisma: PrismaClient, adminId: string, userId: string, courseId: string) {
  return withAudit(prisma, { userId: adminId, role: 'PLATFORM_ADMIN', requestId: `test-${randomUUID()}`, source: 'test' }, (tx) =>
    tx.enrollment.create({ data: { userId, courseId, source: 'MANUAL_GRANT', grantedById: adminId, grantReason: 'test' } }),
  );
}

export const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

/**
 * A published, priced course built through the studio API: chapter → [text lesson (free preview), PDF lesson,
 * video lesson, quiz (2 questions)]. Media rows are READY (object bytes are not needed to sign URLs).
 */
export async function publishedCourse(t: TestApp, admin: { id: string; role: AuthUser['role'] }, o: { price?: number; maxAttempts?: number } = {}) {
  const tk = { authorization: `Bearer ${t.tokenFor(admin)}` };
  const api = (p: string) => `/api/v1${p}`;
  const course = (await t.http().post(api('/courses')).set(tk).send({ title: `Course ${randomUUID().slice(0, 6)}`, language: 'en', overview: doc('overview') })).body;
  const mk = async (body: object) => (await t.http().post(api('/nodes')).set(tk).send({ courseId: course.id, ...body })).body;
  const media = (kind: 'PDF' | 'VIDEO' | 'IMAGE', mimeType: string) =>
    withSystem(t.prisma, 'test', (tx) =>
      tx.mediaAsset.create({ data: { courseId: course.id, kind, provider: 'S3', storageKey: `courses/${course.id}/${randomUUID()}/f`, originalFilename: `f.${kind.toLowerCase()}`, mimeType, status: 'READY', createdById: admin.id } }),
    );
  const ch = await mk({ parentId: null, nodeType: 'CHAPTER', title: 'অধ্যায় ১', sortKey: 'a0' });
  const text = await mk({ parentId: ch.id, nodeType: 'LESSON', title: 't', sortKey: 'a0' });
  const pdfL = await mk({ parentId: ch.id, nodeType: 'LESSON', title: 'p', sortKey: 'a1' });
  const videoL = await mk({ parentId: ch.id, nodeType: 'LESSON', title: 'v', sortKey: 'a2' });
  const quizN = await mk({ parentId: ch.id, nodeType: 'QUIZ', title: 'Quiz', sortKey: 'a3' });
  const pdf = await media('PDF', 'application/pdf');
  const video = await media('VIDEO', 'video/mp4');
  const image = await media('IMAGE', 'image/png');
  const draft = (id: string, body: object) => t.http().post(api(`/nodes/${id}/draft`)).set(tk).send(body).expect(200);
  await draft(text.id, { title: 'Text lesson', contentKind: 'TEXT', body: doc('hello') });
  await draft(pdfL.id, { title: 'PDF lesson', contentKind: 'PDF', mediaAssetId: pdf.id });
  await draft(videoL.id, { title: 'Video lesson', contentKind: 'VIDEO', mediaAssetId: video.id });
  await t.http().patch(api(`/nodes/${text.id}`)).set(tk).send({ lockVersion: 0, isFreePreview: true }).expect(200);
  const q = (prompt: string, opts: [string, boolean][]) =>
    t.http().post(api(`/quizzes/${quizN.quizId}/questions`)).set(tk).send({ questionType: 'SINGLE_CHOICE', prompt: doc(prompt), sortKey: `a${prompt.length}`, options: opts.map(([label, isCorrect], i) => ({ label, isCorrect, sortKey: `a${i}` })) }).expect(201);
  await q('2+2', [['4', true], ['5', false]]);
  const quiz = (await q('3+3?', [['6', true], ['7', false]])).body;
  if (o.maxAttempts) await t.http().patch(api(`/quizzes/${quizN.quizId}`)).set(tk).send({ lockVersion: quiz.lockVersion, maxAttempts: o.maxAttempts }).expect(200);
  for (const id of [text.id, pdfL.id, videoL.id, quizN.id, ch.id]) await t.http().post(api(`/nodes/${id}/publish`)).set(tk).expect(200);
  const priced = (await t.http().patch(api(`/courses/${course.id}`)).set(tk).send({ lockVersion: course.lockVersion, price: o.price ?? 1000 })).body;
  await t.http().post(api(`/courses/${course.id}/publish`)).set(tk).expect(200);
  return { course: { ...priced, status: 'PUBLISHED' }, chapter: ch, text, pdfLesson: pdfL, videoLesson: videoL, quizNode: quizN, quizId: quizN.quizId as string, pdf, video, image, tk };
}
