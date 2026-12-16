import { withSystem } from '@shikhi/db';
import { createHmac } from 'node:crypto';
import { MediaService } from '../src/modules/media/media.service';
import { bearer, createTestApp, personas, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let tk: Record<string, string>;
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  tk = bearer(p.token('COURSE_TEACHER')!);
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const api = (path: string) => `/api/v1${path}`;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

async function uploadTo(upload: { url: string; fields: Record<string, string> }, bytes: Buffer, type: string) {
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.fields)) form.append(k, v);
  form.append('file', new Blob([bytes], { type }), 'f');
  return fetch(upload.url, { method: 'POST', body: form });
}

const start = (body: object) => t.http().post(api('/media/uploads')).set(tk).send({ courseId: p.course.id, ...body });

it('presigned POST → browser upload → complete → READY (T-04)', async () => {
  const r = await start({ kind: 'PDF', filename: 'নোট (1).pdf', mimeType: 'application/pdf', sizeBytes: PDF.length });
  expect(r.status).toBe(201);
  expect(r.body.upload.kind).toBe('s3-post');
  const asset = await t.prisma.mediaAsset.findUniqueOrThrow({ where: { id: r.body.assetId } });
  expect(asset).toMatchObject({ status: 'PENDING_UPLOAD', kind: 'PDF', visibility: 'PRIVATE' });
  expect(asset.storageKey).toMatch(new RegExp(`^courses/${p.course.id}/${r.body.assetId}/[A-Za-z0-9._-]+$`));
  expect((await uploadTo(r.body.upload.post, PDF, 'application/pdf')).status).toBeLessThan(300);
  const done = await t.http().post(api(`/media/uploads/${r.body.assetId}/complete`)).set(tk);
  expect(done.body).toMatchObject({ status: 'READY', sizeBytes: PDF.length });
  expect((await t.http().post(api(`/media/uploads/${r.body.assetId}/complete`)).set(tk)).body.status).toBe('READY'); // idempotent
});

it('type and size are checked before the URL is issued and again at complete', async () => {
  expect((await start({ kind: 'PDF', filename: 'x.exe', mimeType: 'application/x-msdownload', sizeBytes: 10 })).body.details.fields.mimeType).toBe('FILE_TYPE');
  expect((await start({ kind: 'IMAGE', filename: 'x.png', mimeType: 'image/png', sizeBytes: 11 * 1024 * 1024 })).body.details.fields.sizeBytes).toBe('FILE_TOO_LARGE');
  const r = await start({ kind: 'IMAGE', filename: 'x.png', mimeType: 'image/png', sizeBytes: 100 });
  expect((await t.http().post(api(`/media/uploads/${r.body.assetId}/complete`)).set(tk)).body.details.fields.file).toBe('REQUIRED');
  // A browser that rewrites the signed Content-Type: AWS S3 refuses it (policy). The local stand-in (SeaweedFS)
  // doesn't enforce POST policies, so the API's own check at complete must catch it either way.
  const tampered = await uploadTo({ ...r.body.upload.post, fields: { ...r.body.upload.post.fields, 'Content-Type': 'application/pdf' } }, PDF, 'application/pdf');
  if (tampered.status < 300) {
    const c = await t.http().post(api(`/media/uploads/${r.body.assetId}/complete`)).set(tk);
    expect(c.body.details.fields.file).toBe('FILE_TYPE');
    expect((await t.prisma.mediaAsset.findUniqueOrThrow({ where: { id: r.body.assetId } })).status).toBe('FAILED');
  }
});

it('video via the stub provider; signed webhook → media queue → READY; bad signature hidden', async () => {
  const r = await start({ kind: 'VIDEO', filename: 'intro.mp4', mimeType: 'video/mp4', sizeBytes: 1000 });
  const asset = await t.prisma.mediaAsset.findUniqueOrThrow({ where: { id: r.body.assetId } });
  const body = JSON.stringify({ storageKey: asset.storageKey, status: 'READY', durationSeconds: 95 });
  const sig = createHmac('sha256', 'test-webhook-secret').update(body).digest('hex');
  const hook = (s: string) => t.http().post(api('/media/webhooks/stub')).set('content-type', 'application/json').set('x-webhook-signature', s).send(body);
  expect((await hook('0'.repeat(64))).status).toBe(404);
  await hook(sig).expect(204);
  expect(await t.prisma.outboxEvent.count({ where: { aggregateId: asset.id, eventType: 'MEDIA_WEBHOOK' } })).toBe(1);
  await withSystem(t.prisma, 'test', (tx) => tx.mediaAsset.update({ where: { id: asset.id }, data: { status: 'PROCESSING' } }));
  const media = t.app.get(MediaService);
  expect(await media.applyWebhook({ storageKey: asset.storageKey, status: 'READY', durationSeconds: 95 })).toBe('READY');
  expect(await media.applyWebhook({ storageKey: asset.storageKey, status: 'FAILED' })).toBe('ignored'); // late / repeated
  expect(await t.prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ status: 'READY', durationSeconds: 95 });
});

it('list shows where a file is used; a file a live lesson uses cannot be deleted', async () => {
  const r = await start({ kind: 'PDF', filename: 'a.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length });
  await uploadTo(r.body.upload.post, PDF, 'application/pdf');
  await t.http().post(api(`/media/uploads/${r.body.assetId}/complete`)).set(tk).expect(200);
  const ch = (await t.http().post(api('/nodes')).set(tk).send({ courseId: p.course.id, parentId: null, nodeType: 'CHAPTER', title: 'M', sortKey: `m${Date.now()}` })).body;
  const l = (await t.http().post(api('/nodes')).set(tk).send({ courseId: p.course.id, parentId: ch.id, nodeType: 'LESSON', title: 'L', sortKey: 'a0' })).body;
  await t.http().post(api(`/nodes/${l.id}/draft`)).set(tk).send({ title: 'PDF lesson', contentKind: 'PDF', mediaAssetId: r.body.assetId }).expect(200);
  await t.http().post(api(`/nodes/${l.id}/publish`)).set(tk).expect(200);
  const list = (await t.http().get(api(`/courses/${p.course.id}/media`)).set(tk)).body;
  expect(list.find((a: { id: string }) => a.id === r.body.assetId).usedBy).toEqual([{ nodeId: l.id, as: 'MAIN', revision: 'PUBLISHED' }]);
  expect((await t.http().delete(api(`/media/${r.body.assetId}`)).set(tk)).body.code).toBe('MEDIA_IN_USE');
  const unused = await start({ kind: 'PDF', filename: 'b.pdf', mimeType: 'application/pdf', sizeBytes: 10 });
  await t.http().delete(api(`/media/${unused.body.assetId}`)).set(tk).expect(204);
  expect((await t.prisma.mediaAsset.findUniqueOrThrow({ where: { id: unused.body.assetId } })).status).toBe('DELETED');
});

it('hourly cleanup removes uploads abandoned for 24 h, and only those', async () => {
  const fresh = await start({ kind: 'PDF', filename: 'fresh.pdf', mimeType: 'application/pdf', sizeBytes: 10 });
  const old = await start({ kind: 'PDF', filename: 'old.pdf', mimeType: 'application/pdf', sizeBytes: 10 });
  await withSystem(t.prisma, 'test', (tx) => tx.$executeRaw`UPDATE media_assets SET created_at = UTC_TIMESTAMP(3) - INTERVAL 25 HOUR WHERE id = ${old.body.assetId}`);
  const { removed } = await t.app.get(MediaService).cleanup();
  expect(removed).toBeGreaterThanOrEqual(1);
  expect(await t.prisma.mediaAsset.count({ where: { id: old.body.assetId } })).toBe(0);
  expect(await t.prisma.mediaAsset.count({ where: { id: fresh.body.assetId } })).toBe(1);
});
