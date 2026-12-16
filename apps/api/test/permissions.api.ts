import { openApiDocument } from '../src/bootstrap';
import { bearer, createTestApp, createUser, resetRateLimits, type TestApp } from './helpers';

// X-04, BE-6.1: every documented route, checked without a token and with a student token.
// Course-scoped rules (teacher vs course admin) are matrix-tested per module with real courses.
let t: TestApp;
let student: Record<string, string>;
let ops: { method: string; path: string; url: string; secured: boolean }[];
const ZERO = '00000000-0000-7000-8000-000000000000';
// Public routes that answer 401 by design: refresh without its cookie + CSRF header means "no session".
const PUBLIC_401 = new Set(['post /api/v1/auth/refresh']);
const PARAM: Record<string, string> = { slug: 'no-such-course', provider: 'stub', queue: 'maintenance', jobId: 'x', key: 'no_such' };

beforeAll(async () => {
  t = await createTestApp();
  student = bearer(t.tokenFor(await createUser(t.prisma, 'STUDENT')));
  const doc = openApiDocument(t.app);
  ops = Object.entries(doc.paths).flatMap(([path, item]) =>
    Object.entries(item as Record<string, { security?: unknown[] }>).map(([method, op]) => ({
      method, path, secured: !!op.security?.length,
      url: path.replace(/\{(\w+)\}/g, (_, k: string) => PARAM[k] ?? ZERO),
    })),
  );
});
afterAll(() => t.close());

const send = async (o: (typeof ops)[number], headers: Record<string, string> = {}) => {
  await resetRateLimits(t);
  const r = t.http()[o.method as 'get'](o.url).set(headers).set('idempotency-key', 'perm-check-00000001');
  return o.method === 'get' || o.method === 'delete' ? r : r.send({});
};

it('documents a meaningful number of routes', () => expect(ops.length).toBeGreaterThan(90));

it('every secured route refuses anonymous callers with 401; public routes never ask for a token', async () => {
  const wrong: string[] = [];
  for (const o of ops) {
    const s = (await send(o)).status;
    const ok = o.secured ? s === 401 : (s !== 401 || PUBLIC_401.has(`${o.method} ${o.path}`)) && s < 500;
    if (!ok) wrong.push(`${o.method.toUpperCase()} ${o.path} → ${s}`);
  }
  expect(wrong).toEqual([]);
});

it('every /admin route is invisible (404) to a student, and no route crashes', async () => {
  const wrong: string[] = [];
  for (const o of ops) {
    const s = (await send(o, student)).status;
    if (o.path.startsWith('/api/v1/admin') ? s !== 404 : s >= 500) wrong.push(`${o.method.toUpperCase()} ${o.path} → ${s}`);
  }
  expect(wrong).toEqual([]);
});

it('every admin route is documented as secured', () => {
  expect(ops.filter((o) => o.path.startsWith('/api/v1/admin') && !o.secured).map((o) => o.path)).toEqual([]);
});

it('security headers on API responses', async () => {
  const r = await t.http().get('/api/v1/courses');
  expect(r.headers).toMatchObject({
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'DENY',
    'content-security-policy': expect.stringContaining("frame-ancestors 'none'"),
  });
  expect(r.headers['x-powered-by']).toBeUndefined();
});
