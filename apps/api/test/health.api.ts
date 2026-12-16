import { createTestApp, type TestApp } from './helpers';

let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());

it('/healthz is up and unversioned', async () => {
  expect((await t.http().get('/healthz')).body).toEqual({ status: 'ok' });
  expect((await t.http().get('/api/v1/healthz')).status).toBe(404);
});

it('/readyz reports MySQL, Redis and S3', async () => {
  const r = await t.http().get('/readyz');
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ mysql: 'ok', redis: 'ok', s3: 'ok' });
});
