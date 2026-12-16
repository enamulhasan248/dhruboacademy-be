// Edge-case tests for the EdTech schema (MySQL 8).
// Run through tools/test-db.sh, or directly:
//   TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3307/edtech_test node test/edge-cases.test.mjs
//
// Fixtures are committed once; every test runs in its own transaction that is
// rolled back, so tests are independent. Expected failures are asserted by the
// error code at the start of MESSAGE_TEXT ('ALREADY_ENROLLED: …') or by MySQL
// errno (1062 duplicate key, 3819 CHECK, 1452 FK).
import mysql from 'mysql2/promise';
import { randomUUID as uuid } from 'node:crypto';
import { readFileSync } from 'node:fs';

const DB_URL = process.env.TEST_DATABASE_URL ?? 'mysql://root:root@127.0.0.1:3307/edtech_test';
const db = await mysql.createConnection({ uri: DB_URL, multipleStatements: true, dateStrings: true, timezone: 'Z' });
await db.query("SET time_zone = '+00:00'");

// Tables whose updated_at has no DB default (Prisma's @updatedAt is client-side).
const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
const UPDATED_AT = new Set();
for (const m of schema.matchAll(/^model\s+\w+\s*\{([\s\S]*?)^\}/gm)) {
  const t = m[1].match(/@@map\("([^"]+)"\)/)?.[1];
  if (t && /@updatedAt/.test(m[1])) UPDATED_AT.add(t);
}
const BIGINT_ID = new Set(['attribution_touches', 'course_slug_redirects', 'transaction_logs', 'analytics_events',
  'search_logs', 'notification_logs', 'notification_suppressions', 'outbox_events', 'audit_logs', 'auth_events',
  'payment_gateway_events', 'media_access_logs']);

const now = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString().slice(0, 23).replace('T', ' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const tag = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

async function q(sql, params = [], conn = db) { const [rows] = await conn.query(sql, params); return rows; }
async function one(sql, params = [], conn = db) { return (await q(sql, params, conn))[0]; }
async function val(sql, params = [], conn = db) { const r = await one(sql, params, conn); return r ? Object.values(r)[0] : undefined; }

async function ins(table, row, conn = db) {
  const r = { ...row };
  if (!BIGINT_ID.has(table) && table !== 'platform_settings' && table !== 'order_number_counters' && !r.id) r.id = uuid();
  if (UPDATED_AT.has(table) && !r.updated_at) r.updated_at = now();
  for (const k of Object.keys(r)) if (r[k] !== null && typeof r[k] === 'object') r[k] = JSON.stringify(r[k]);
  const cols = Object.keys(r);
  await conn.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => r[c]));
  return r.id;
}
async function upd(table, id, set, conn = db) {
  const s = { ...set };
  if (UPDATED_AT.has(table)) s.updated_at = now();
  for (const k of Object.keys(s)) if (s[k] !== null && typeof s[k] === 'object') s[k] = JSON.stringify(s[k]);
  const cols = Object.keys(s);
  await conn.query(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => s[c]), id]);
}

async function actor(id, source = 'test', conn = db) {
  await conn.query('SET @app_actor_id = ?, @app_source = ?, @app_request_id = ?, @app_action = NULL, @app_reason = NULL',
    [id, source, `req-${tag()}`]);
}

class AssertionError extends Error {}
function assert(cond, msg) { if (!cond) throw new AssertionError(msg); }
function eq(a, b, msg) { assert(String(a) === String(b), `${msg ?? 'expected equal'}: got ${a}, want ${b}`); }

async function rejects(expected, fn) {
  try { await fn(); } catch (e) {
    if (e instanceof AssertionError) throw e;
    const ok = typeof expected === 'number' ? e.errno === expected : String(e.message).startsWith(`${expected}:`);
    if (ok) return;
    throw new AssertionError(`expected ${expected}, got errno ${e.errno}: ${e.message}`);
  }
  throw new AssertionError(`expected ${expected}, but it succeeded`);
}

const results = { pass: 0, fail: 0, failures: [] };
let group = '';
async function test(name, fn) {
  await db.query('START TRANSACTION');
  await actor(F.admin);
  try { await fn(); results.pass++; process.stdout.write('.'); }
  catch (e) { results.fail++; results.failures.push(`${group} › ${name}\n    ${e.message}`); process.stdout.write('F'); }
  finally { await db.query('ROLLBACK'); }
}
const describe = (g) => { group = g; };

// ---------------------------------------------------------------- builders
async function mkUser(role, email, extra = {}) {
  return ins('users', { email, full_name: email.split('@')[0], role, email_verified_at: now(),
    password_hash: '$argon2id$v=19$test', ...extra });
}
async function mkCourse(admin, price, slug, extra = {}) {
  return ins('courses', { slug, title: `Course ${slug}`, language: 'bn', price, course_admin_id: admin, created_by_id: admin, ...extra });
}
async function mkNode(course, parent, type, key, extra = {}) {
  return ins('content_nodes', { course_id: course, parent_id: parent, node_type: type, sort_key: key,
    title: `${type} ${key}`, created_by_id: F.admin ?? null, ...extra });
}
async function mkMedia(course, kind, status = 'READY', extra = {}) {
  return ins('media_assets', { course_id: course, kind, provider: kind === 'VIDEO' ? 'BUNNY_STREAM' : 'S3',
    storage_key: `k/${tag()}`, original_filename: `f.${kind.toLowerCase()}`, mime_type: 'application/octet-stream',
    status, created_by_id: F.admin, ...extra });
}
async function mkDraft(node, course, extra = {}) {
  return ins('content_revisions', { node_id: node, course_id: course, content_kind: 'TEXT', title: 'Lesson',
    body: { type: 'doc', content: [] }, created_by_id: F.admin, ...extra });
}
async function mkLesson(course, parent, key, { publish = true, ...extra } = {}) {
  const id = await mkNode(course, parent, 'LESSON', key, extra);
  await mkDraft(id, course, { title: `Lesson ${key}` });
  if (publish) await q('CALL sp_publish_lesson(?, ?)', [id, F.admin]);
  return id;
}
async function publishNode(id) { await upd('content_nodes', id, { status: 'PUBLISHED' }); }
async function mkOrder(user, course, price, opts = {}) {
  const id = await ins('orders', { user_id: user, course_id: course, list_price: price,
    total_amount: opts.total ?? price, coupon_code: opts.coupon ?? null });
  return id;
}
async function startPayment(order, amount) {
  return ins('payments', { order_id: order, tran_id: `T${tag()}`, amount });
}
async function validate(pay, extra = {}) {
  const p = await one('SELECT amount FROM payments WHERE id = ?', [pay]);
  await upd('payments', pay, { status: 'VALIDATED', val_id: `V${tag()}`, validated_amount: p.amount,
    validated_currency: 'BDT', ...extra });
}
async function buy(user, course, price, opts = {}) {
  const order = await mkOrder(user, course, price, opts);
  const total = await val('SELECT total_amount FROM orders WHERE id = ?', [order]);
  if (Number(total) > 0) { const p = await startPayment(order, total); await validate(p, opts.payment); return { order, payment: p }; }
  return { order };
}
async function enrollment(user, course) {
  return one('SELECT * FROM enrollments WHERE user_id = ? AND course_id = ?', [user, course]);
}
async function setSetting(key, value) {
  await q('UPDATE platform_settings SET `value` = CAST(? AS JSON), updated_at = ? WHERE setting_key = ?', [String(value), now(), key]);
}

// ---------------------------------------------------------------- fixtures
const F = {};
async function fixtures() {
  await db.query('START TRANSACTION');
  await actor(null, 'fixtures');
  F.admin = await mkUser('PLATFORM_ADMIN', 'admin@test.bd');
  await actor(F.admin, 'fixtures');
  F.t1 = await mkUser('TEACHER', 't1@test.bd');
  F.t2 = await mkUser('TEACHER', 't2@test.bd');
  F.t3 = await mkUser('TEACHER', 't3@test.bd');
  F.s1 = await mkUser('STUDENT', 's1@test.bd');
  F.s2 = await mkUser('STUDENT', 's2@test.bd');
  F.s3 = await mkUser('STUDENT', 's3@test.bd');
  F.sUnverified = await mkUser('STUDENT', 'new@test.bd', { email_verified_at: null });

  // C1: chapter > section > sub-section > lessons, a free preview, a quiz
  F.c1 = await mkCourse(F.t1, 1000, 'course-one');
  await ins('course_teachers', { course_id: F.c1, user_id: F.t2, added_by_id: F.t1 });
  F.ch1 = await mkNode(F.c1, null, 'CHAPTER', 'a0');
  F.sec1 = await mkNode(F.c1, F.ch1, 'SECTION', 'a0');
  F.sub1 = await mkNode(F.c1, F.sec1, 'SUBSECTION', 'a0');
  F.l1 = await mkLesson(F.c1, F.sub1, 'a0');
  F.l2 = await mkLesson(F.c1, F.sec1, 'a1');
  F.l3 = await mkLesson(F.c1, F.ch1, 'a2', { is_free_preview: 1 });
  F.mVideo = await mkMedia(F.c1, 'VIDEO', 'READY');
  F.mVideoProcessing = await mkMedia(F.c1, 'VIDEO', 'PROCESSING');
  F.qzNode = await mkNode(F.c1, F.ch1, 'QUIZ', 'a3');
  F.quiz = await ins('quizzes', { node_id: F.qzNode, course_id: F.c1, max_attempts: 2 });
  F.qq1 = await ins('quiz_questions', { quiz_id: F.quiz, question_type: 'SINGLE_CHOICE', prompt: { t: 'q1' }, sort_key: 'a0' });
  F.qo1 = await ins('quiz_options', { question_id: F.qq1, label: 'right', is_correct: 1, sort_key: 'a0' });
  F.qo2 = await ins('quiz_options', { question_id: F.qq1, label: 'wrong', is_correct: 0, sort_key: 'a1' });
  for (const n of [F.ch1, F.sec1, F.sub1, F.qzNode]) await publishNode(n);
  await upd('courses', F.c1, { status: 'PUBLISHED' });
  await ins('course_revenue_shares', { course_id: F.c1, teacher_id: F.t1, share_percent: 70, effective_from: '2020-01-01 00:00:00', set_by_id: F.admin });
  await ins('course_revenue_shares', { course_id: F.c1, teacher_id: F.t2, share_percent: 20, effective_from: '2020-01-01 00:00:00', set_by_id: F.admin });

  // C2 (other teacher), C3 free, C4 draft
  F.c2 = await mkCourse(F.t2, 500, 'course-two');
  F.c2ch = await mkNode(F.c2, null, 'CHAPTER', 'a0');
  F.c2l1 = await mkLesson(F.c2, F.c2ch, 'a0');
  await publishNode(F.c2ch);
  await upd('courses', F.c2, { status: 'PUBLISHED' });
  F.mPdfC2 = await mkMedia(F.c2, 'PDF', 'READY');
  F.c3 = await mkCourse(F.t1, 0, 'free-course');
  F.c3ch = await mkNode(F.c3, null, 'CHAPTER', 'a0');
  await mkLesson(F.c3, F.c3ch, 'a0');
  await publishNode(F.c3ch);
  await upd('courses', F.c3, { status: 'PUBLISHED' });
  F.c4 = await mkCourse(F.t1, 800, 'draft-course');

  // Coupons
  const coupon = (code, course, type, value, by, extra = {}) =>
    ins('coupons', { code, course_id: course, discount_type: type, discount_value: value, created_by_id: by, ...extra });
  F.cp10 = await coupon('TEN', F.c1, 'PERCENT', 10, F.t1, { max_redemptions: 100 });
  F.cpFull = await coupon('FREE100', F.c1, 'PERCENT', 100, F.t1);
  F.cpLast = await coupon('LASTONE', F.c2, 'FIXED', 100, F.t2, { max_redemptions: 1 });
  F.cpPlat = await coupon('PLATFORM20', null, 'PERCENT', 20, F.admin, { per_user_limit: 1 });
  F.cpExpired = await coupon('OLDDEAL', F.c1, 'PERCENT', 10, F.t1, { starts_at: '2020-01-01 00:00:00', ends_at: '2021-01-01 00:00:00' });
  F.cpOff = await coupon('PAUSED', F.c1, 'PERCENT', 10, F.t1, { is_active: 0 });
  F.cpTiny = await coupon('ALMOST', F.c2, 'FIXED', 495, F.t2);
  await db.query('COMMIT');
}

// =============================================================================
async function run() {
  await fixtures();

  describe('accounts');
  await test('email is unique regardless of case and spaces', async () => {
    await rejects(1062, () => mkUser('STUDENT', '  S1@Test.BD '));
  });
  await test('malformed email is rejected', async () => {
    await rejects(3819, () => mkUser('STUDENT', 'not-an-email'));
  });
  await test('same unverified phone allowed twice, only one can verify it', async () => {
    const a = await mkUser('STUDENT', `a${tag()}@x.bd`, { phone: '+8801711111111' });
    const b = await mkUser('STUDENT', `b${tag()}@x.bd`, { phone: '+8801711111111' });
    await upd('users', a, { phone_verified_at: now() });
    await rejects(1062, () => upd('users', b, { phone_verified_at: now() }));
  });
  await test('changing the email clears its verification', async () => {
    await upd('users', F.s1, { email: 'new-s1@test.bd' });
    eq(await val('SELECT email_verified_at IS NULL FROM users WHERE id = ?', [F.s1]), 1);
  });
  await test('suspension needs a reason and revokes all sessions (A-02)', async () => {
    await ins('auth_sessions', { user_id: F.s1, family_id: uuid(), token_hash: 'a'.repeat(64), expires_at: now(86400000) });
    await rejects('STATUS_REASON_REQUIRED', () => upd('users', F.s1, { status: 'SUSPENDED' }));
    await upd('users', F.s1, { status: 'SUSPENDED', status_reason: 'chargeback' });
    eq(await val('SELECT COUNT(*) FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL', [F.s1]), 0);
    eq(await val("SELECT revoke_reason FROM auth_sessions WHERE user_id = ?", [F.s1]), 'USER_SUSPENDED');
  });
  await test('suspended user cannot get a session', async () => {
    await upd('users', F.s1, { status: 'SUSPENDED', status_reason: 'x' });
    await rejects('USER_NOT_ACTIVE', () => ins('auth_sessions', { user_id: F.s1, family_id: uuid(), token_hash: 'b'.repeat(64), expires_at: now(86400000) }));
  });
  await test('revoked session cannot be revived', async () => {
    const s = await ins('auth_sessions', { user_id: F.s2, family_id: uuid(), token_hash: 'c'.repeat(64), expires_at: now(86400000) });
    await q("UPDATE auth_sessions SET revoked_at = ?, revoke_reason = 'LOGOUT' WHERE id = ?", [now(), s]);
    await rejects('SESSION_REVOKED', () => q('UPDATE auth_sessions SET revoked_at = NULL, revoke_reason = NULL WHERE id = ?', [s]));
  });
  await test('password change revokes sessions and open reset links', async () => {
    await ins('auth_sessions', { user_id: F.s2, family_id: uuid(), token_hash: 'd'.repeat(64), expires_at: now(86400000) });
    await ins('verification_tokens', { user_id: F.s2, purpose: 'PASSWORD_RESET', target: 's2@test.bd', token_hash: 'e'.repeat(64), expires_at: now(3600000) });
    await upd('users', F.s2, { password_hash: '$argon2id$new' });
    eq(await val('SELECT COUNT(*) FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL', [F.s2]), 0);
    eq(await val('SELECT COUNT(*) FROM verification_tokens WHERE user_id = ? AND live_guard = 1', [F.s2]), 0);
  });
  await test('"resend code" cannot leave two live tokens', async () => {
    const t = { user_id: F.s3, purpose: 'EMAIL_VERIFY', target: 's3@test.bd', expires_at: now(3600000) };
    const first = await ins('verification_tokens', { ...t, token_hash: 'f'.repeat(64) });
    await rejects(1062, () => ins('verification_tokens', { ...t, token_hash: '1'.repeat(64) }));
    await q('UPDATE verification_tokens SET invalidated_at = ? WHERE id = ?', [now(), first]);
    await ins('verification_tokens', { ...t, token_hash: '2'.repeat(64) });
  });
  await test('token locked after max attempts', async () => {
    const id = await ins('verification_tokens', { user_id: F.s3, purpose: 'PASSWORD_RESET', target: 's3@test.bd', token_hash: '3'.repeat(64), expires_at: now(3600000), attempts: 5 });
    await rejects('TOKEN_LOCKED', () => q('UPDATE verification_tokens SET consumed_at = ? WHERE id = ?', [now(), id]));
  });
  await test('last platform admin cannot be demoted or suspended', async () => {
    await rejects('LAST_PLATFORM_ADMIN', () => upd('users', F.admin, { role: 'TEACHER' }));
    await rejects('LAST_PLATFORM_ADMIN', () => upd('users', F.admin, { status: 'SUSPENDED', status_reason: 'x' }));
  });
  await test('teacher with courses cannot become a student', async () => {
    await rejects('USER_HAS_TEACHING_ASSIGNMENTS', () => upd('users', F.t2, { role: 'STUDENT' }));
  });
  await test('users are never hard-deleted', async () => {
    await rejects('USER_DELETE_FORBIDDEN', () => q('DELETE FROM users WHERE id = ?', [F.s3]));
  });
  await test('temporary password needs an expiry (T-01)', async () => {
    await rejects(3819, () => mkUser('TEACHER', `tmp${tag()}@x.bd`, { must_change_password: 1 }));
  });

  describe('courses');
  await test('creator becomes an ACTIVE course teacher automatically', async () => {
    eq(await val("SELECT status FROM course_teachers WHERE course_id = ? AND user_id = ?", [F.c4, F.t1]), 'ACTIVE');
  });
  await test('a student cannot be course admin or course teacher', async () => {
    await rejects('INVALID_COURSE_ADMIN', () => mkCourse(F.s1, 100, `s-${tag()}`));
    await rejects('TEACHER_ROLE_REQUIRED', () => ins('course_teachers', { course_id: F.c1, user_id: F.s1, added_by_id: F.t1 }));
  });
  await test('course starts as draft and needs a published lesson to publish', async () => {
    await rejects('COURSE_MUST_START_AS_DRAFT', () => mkCourse(F.t1, 100, `p-${tag()}`, { status: 'PUBLISHED' }));
    await rejects('COURSE_HAS_NO_PUBLISHED_LESSONS', () => upd('courses', F.c4, { status: 'PUBLISHED' }));
  });
  await test('price must be 0 or at least the gateway minimum', async () => {
    await rejects('PRICE_BELOW_GATEWAY_MIN', () => upd('courses', F.c4, { price: 5 }));
    await upd('courses', F.c4, { price: 0 });
  });
  await test('slug rename keeps a redirect, blocks reuse by others, can be reclaimed', async () => {
    await upd('courses', F.c1, { slug: 'course-one-v2' });
    eq(await val('SELECT course_id FROM course_slug_redirects WHERE old_slug = ?', ['course-one']), F.c1);
    await rejects('SLUG_TAKEN', () => upd('courses', F.c4, { slug: 'course-one' }));
    await upd('courses', F.c1, { slug: 'course-one' });
    eq(await val('SELECT COUNT(*) FROM course_slug_redirects WHERE old_slug = ?', ['course-one']), 0);
  });
  await test('invalid slug is rejected', async () => {
    await rejects(3819, () => upd('courses', F.c4, { slug: 'Bad Slug!' }));
  });
  await test('course admin reassignment in one UPDATE (A-03)', async () => {
    await upd('courses', F.c1, { course_admin_id: F.t3 });
    eq(await val('SELECT status FROM course_teachers WHERE course_id = ? AND user_id = ?', [F.c1, F.t3]), 'ACTIVE');
    eq(await val('SELECT status FROM course_teachers WHERE course_id = ? AND user_id = ?', [F.c1, F.t1]), 'ACTIVE');
    await rejects('CANNOT_REMOVE_COURSE_ADMIN', () => q("UPDATE course_teachers SET status = 'REMOVED', updated_at = ? WHERE course_id = ? AND user_id = ?", [now(), F.c1, F.t3]));
    await q("UPDATE course_teachers SET status = 'REMOVED', updated_at = ? WHERE course_id = ? AND user_id = ?", [now(), F.c1, F.t1]);
  });
  await test('course with active students cannot be deleted, only unpublished', async () => {
    await buy(F.s1, F.c1, 1000);
    await rejects('COURSE_HAS_ACTIVE_ENROLLMENTS', () => upd('courses', F.c1, { deleted_at: now(), deleted_by_id: F.t1, status: 'UNPUBLISHED' }));
    await upd('courses', F.c1, { status: 'UNPUBLISHED' });
  });
  await test('deleting a published course unpublishes it', async () => {
    await upd('courses', F.c2, { deleted_at: now(), deleted_by_id: F.t2 });
    eq(await val('SELECT status FROM courses WHERE id = ?', [F.c2]), 'UNPUBLISHED');
  });
  await test('courses are never hard-deleted', async () => {
    await rejects('COURSE_DELETE_FORBIDDEN', () => q('DELETE FROM courses WHERE id = ?', [F.c4]));
  });

  describe('content tree');
  await test('only chapters at the root', async () => {
    await rejects('INVALID_TREE', () => mkNode(F.c1, null, 'SECTION', 'z0'));
  });
  await test('section under section / lesson under lesson rejected', async () => {
    await rejects('INVALID_TREE', () => mkNode(F.c1, F.sec1, 'SECTION', 'z0'));
    await rejects('INVALID_TREE', () => mkNode(F.c1, F.l1, 'LESSON', 'z0'));
  });
  await test('parent from another course rejected', async () => {
    await rejects('NODE_COURSE_MISMATCH', () => mkNode(F.c2, F.ch1, 'SECTION', 'z0'));
  });
  await test('sibling sort keys unique, compared byte-wise (a0 ≠ A0)', async () => {
    await rejects(1062, () => mkNode(F.c1, F.ch1, 'SECTION', 'a0'));
    await mkNode(F.c1, F.ch1, 'SECTION', 'A0');
    await rejects(1062, () => mkNode(F.c1, null, 'CHAPTER', 'a0'));
  });
  await test('depth follows the parent; move keeps rules', async () => {
    const l = await mkLesson(F.c1, F.ch1, 'b0', { publish: false });
    eq(await val('SELECT depth FROM content_nodes WHERE id = ?', [l]), 1);
    await upd('content_nodes', l, { parent_id: F.sub1, sort_key: 'b0' });
    eq(await val('SELECT depth FROM content_nodes WHERE id = ?', [l]), 3);
    await rejects('INVALID_TREE', () => upd('content_nodes', l, { parent_id: F.l1 }));
  });
  await test('node type and course are immutable', async () => {
    await rejects('NODE_TYPE_IMMUTABLE', () => upd('content_nodes', F.l1, { node_type: 'QUIZ' }));
  });
  await test('free preview only on lessons', async () => {
    await rejects(3819, () => upd('content_nodes', F.ch1, { is_free_preview: 1 }));
  });
  await test('lesson cannot be published without a published revision', async () => {
    const l = await mkNode(F.c1, F.ch1, 'LESSON', 'c0');
    await rejects('LESSON_NOT_PUBLISHABLE', () => publishNode(l));
    await rejects('NO_DRAFT_TO_PUBLISH', () => q('CALL sp_publish_lesson(?, ?)', [l, F.admin]));
  });
  await test('video lesson cannot go live before transcoding finishes', async () => {
    const l = await mkNode(F.c1, F.ch1, 'LESSON', 'c1');
    await mkDraft(l, F.c1, { content_kind: 'VIDEO', media_asset_id: F.mVideoProcessing, body: null });
    await rejects('MEDIA_NOT_READY', () => q('CALL sp_publish_lesson(?, ?)', [l, F.admin]));
  });
  await test('file from another course / wrong file type rejected', async () => {
    const l = await mkNode(F.c1, F.ch1, 'LESSON', 'c2');
    await rejects('MEDIA_FROM_OTHER_COURSE', () => mkDraft(l, F.c1, { content_kind: 'PDF', media_asset_id: F.mPdfC2 }));
    await rejects('MEDIA_KIND_MISMATCH', () => mkDraft(l, F.c1, { content_kind: 'PDF', media_asset_id: F.mVideo }));
  });
  await test('publishing: one live revision, history kept, node title follows', async () => {
    await mkDraft(F.l1, F.c1, { title: 'Lesson v2' });
    await rejects(1062, () => mkDraft(F.l1, F.c1, { title: 'second draft' }));
    await q('CALL sp_publish_lesson(?, ?)', [F.l1, F.t1]);
    eq(await val("SELECT COUNT(*) FROM content_revisions WHERE node_id = ? AND status = 'PUBLISHED'", [F.l1]), 1);
    eq(await val("SELECT COUNT(*) FROM content_revisions WHERE node_id = ? AND status = 'SUPERSEDED'", [F.l1]), 1);
    eq(await val('SELECT title FROM content_nodes WHERE id = ?', [F.l1]), 'Lesson v2');
  });
  await test('live and superseded revisions are immutable', async () => {
    const r = await val("SELECT id FROM content_revisions WHERE node_id = ? AND status = 'PUBLISHED'", [F.l1]);
    await rejects('REVISION_IMMUTABLE', () => upd('content_revisions', r, { title: 'sneaky edit' }));
    await rejects('REVISION_DELETE_FORBIDDEN', () => q('DELETE FROM content_revisions WHERE id = ?', [r]));
  });
  await test('soft delete of a subtree, restore brings back exactly that batch', async () => {
    await rejects('NODE_HAS_LIVE_CHILDREN', () => upd('content_nodes', F.sec1, { deleted_at: now() }));
    // lesson l2 deleted on its own first
    await upd('content_nodes', F.l2, { deleted_at: now() });
    await q('CALL sp_soft_delete_node(?, ?)', [F.sec1, F.t1]);
    eq(await val('SELECT COUNT(DISTINCT delete_batch_id) FROM content_nodes WHERE id IN (?, ?, ?)', [F.sec1, F.sub1, F.l1]), 1);
    await rejects('NOT_BATCH_ROOT', () => q('CALL sp_restore_node(?, ?)', [F.l1, F.admin]));
    await rejects('PARENT_DELETED', () => upd('content_nodes', F.l1, { deleted_at: null }));
    await q('CALL sp_restore_node(?, ?)', [F.sec1, F.admin]);
    eq(await val('SELECT COUNT(*) FROM content_nodes WHERE id IN (?, ?, ?) AND deleted_at IS NULL', [F.sec1, F.sub1, F.l1]), 3);
    eq(await val('SELECT deleted_at IS NOT NULL FROM content_nodes WHERE id = ?', [F.l2]), 1);
  });
  await test('deleted nodes are frozen and take no children', async () => {
    await upd('content_nodes', F.l3, { deleted_at: now() });
    await rejects('NODE_DELETED', () => upd('content_nodes', F.l3, { title: 'x' }));
    await q('CALL sp_soft_delete_node(?, ?)', [F.sub1, F.admin]);
    await rejects('PARENT_DELETED', () => mkNode(F.c1, F.sub1, 'LESSON', 'z9'));
  });
  await test('nodes are never hard-deleted', async () => {
    await rejects('NODE_HARD_DELETE_FORBIDDEN', () => q('DELETE FROM content_nodes WHERE id = ?', [F.l3]));
  });
  await test('restore blocked when a live sibling took the sort key', async () => {
    await upd('content_nodes', F.l3, { deleted_at: now() });
    await mkNode(F.c1, F.ch1, 'LESSON', 'a2');
    await rejects('SORT_KEY_CONFLICT', () => q('CALL sp_restore_node(?, ?)', [F.l3, F.admin]));
  });
  await test('video / PDF can never be public', async () => {
    await rejects(3819, () => mkMedia(F.c1, 'VIDEO', 'READY', { visibility: 'PUBLIC' }));
  });
  await test('file used by a live lesson cannot be deleted', async () => {
    const l = await mkNode(F.c1, F.ch1, 'LESSON', 'd0');
    await mkDraft(l, F.c1, { content_kind: 'VIDEO', media_asset_id: F.mVideo, body: null });
    await q('CALL sp_publish_lesson(?, ?)', [l, F.admin]);
    await rejects('MEDIA_IN_USE', () => upd('media_assets', F.mVideo, { status: 'DELETED' }));
  });
  await test('quiz with a malformed question cannot be published', async () => {
    const n = await mkNode(F.c1, F.ch1, 'QUIZ', 'e0');
    const qz = await ins('quizzes', { node_id: n, course_id: F.c1 });
    const qq = await ins('quiz_questions', { quiz_id: qz, question_type: 'SINGLE_CHOICE', prompt: { t: 'x' }, sort_key: 'a0' });
    await ins('quiz_options', { question_id: qq, label: 'A', is_correct: 1, sort_key: 'a0' });
    await ins('quiz_options', { question_id: qq, label: 'B', is_correct: 1, sort_key: 'a1' });
    await rejects('QUIZ_INVALID', () => publishNode(n));
    await q('UPDATE quiz_options SET is_correct = 0, updated_at = ? WHERE question_id = ? AND label = ?', [now(), qq, 'B']);
    await publishNode(n);
  });
  await test('visibility: unpublished section hides its lessons; teachers still see them', async () => {
    await buy(F.s1, F.c1, 1000);
    eq(await val('SELECT fn_can_access_node(?, ?)', [F.s1, F.l1]), 'OK');
    await upd('content_nodes', F.sec1, { status: 'UNPUBLISHED' });
    eq(await val('SELECT fn_can_access_node(?, ?)', [F.s1, F.l1]), 'NODE_NOT_VISIBLE');
    eq(await val('SELECT fn_can_access_node(?, ?)', [F.t2, F.l1]), 'OK');
  });
  await test('free preview for visitors; everything else needs login / purchase', async () => {
    eq(await val('SELECT fn_can_access_node(NULL, ?)', [F.l3]), 'OK');
    eq(await val('SELECT fn_can_access_node(NULL, ?)', [F.l1]), 'LOGIN_REQUIRED');
    eq(await val('SELECT fn_can_access_node(?, ?)', [F.s2, F.l1]), 'NOT_ENROLLED');
  });

  describe('quizzes and progress');
  await test('quiz needs enrollment; double "Start" cannot open two attempts', async () => {
    const att = { quiz_id: F.quiz, course_id: F.c1, user_id: F.s1, questions_snapshot: [] };
    await rejects('QUIZ_ACCESS_DENIED', () => ins('quiz_attempts', att));
    await buy(F.s1, F.c1, 1000);
    await ins('quiz_attempts', att);
    await rejects(1062, () => ins('quiz_attempts', att));
  });
  await test('submitted attempts and their answers are final', async () => {
    await buy(F.s1, F.c1, 1000);
    const a = await ins('quiz_attempts', { quiz_id: F.quiz, course_id: F.c1, user_id: F.s1, questions_snapshot: [] });
    await ins('quiz_attempt_answers', { attempt_id: a, question_id: F.qq1, selected_option_ids: [F.qo1], is_correct: 1, points_awarded: 1 });
    await q("UPDATE quiz_attempts SET status = 'SUBMITTED', score_points = 1, max_points = 1, score_percent = 100, passed = 1 WHERE id = ?", [a]);
    await rejects('ATTEMPT_FINAL', () => q('UPDATE quiz_attempts SET score_points = 0 WHERE id = ?', [a]));
    await rejects('ATTEMPT_FINAL', () => q('UPDATE quiz_attempt_answers SET is_correct = 0 WHERE attempt_id = ?', [a]));
  });
  await test('max attempts enforced; teacher preview does not need enrollment', async () => {
    await buy(F.s1, F.c1, 1000);
    const abandoned = await ins('quiz_attempts', { quiz_id: F.quiz, course_id: F.c1, user_id: F.s1, questions_snapshot: [] });
    await q("UPDATE quiz_attempts SET status = 'ABANDONED' WHERE id = ?", [abandoned]);
    // abandoned attempts don't count; two submitted ones do
    for (let i = 0; i < 2; i++) {
      const a = await ins('quiz_attempts', { quiz_id: F.quiz, course_id: F.c1, user_id: F.s1, questions_snapshot: [] });
      await q("UPDATE quiz_attempts SET status = 'SUBMITTED', score_points = 0, max_points = 1, score_percent = 0, passed = 0 WHERE id = ?", [a]);
    }
    await rejects('QUIZ_ATTEMPTS_EXHAUSTED', () => ins('quiz_attempts', { quiz_id: F.quiz, course_id: F.c1, user_id: F.s1, questions_snapshot: [] }));
    await ins('quiz_attempts', { quiz_id: F.quiz, course_id: F.c1, user_id: F.t2, questions_snapshot: [], is_teacher_preview: 1 });
  });
  await test('answer to a question of another quiz rejected', async () => {
    await buy(F.s1, F.c1, 1000);
    const n = await mkNode(F.c1, F.ch1, 'QUIZ', 'f0');
    const qz = await ins('quizzes', { node_id: n, course_id: F.c1 });
    const other = await ins('quiz_questions', { quiz_id: qz, question_type: 'TRUE_FALSE', prompt: { t: 'x' }, sort_key: 'a0' });
    const a = await ins('quiz_attempts', { quiz_id: F.quiz, course_id: F.c1, user_id: F.s1, questions_snapshot: [] });
    await rejects('QUESTION_NOT_IN_QUIZ', () => ins('quiz_attempt_answers', { attempt_id: a, question_id: other, selected_option_ids: [] }));
  });
  await test('questions are soft-deleted only', async () => {
    await rejects('QUESTION_DELETE_FORBIDDEN', () => q('DELETE FROM quiz_questions WHERE id = ?', [F.qq1]));
  });
  await test('progress needs enrollment, a lesson, and the right course', async () => {
    const p = { user_id: F.s1, course_id: F.c1, node_id: F.l1 };
    await rejects('NOT_ENROLLED', () => ins('lesson_progress', p));
    await buy(F.s1, F.c1, 1000);
    await rejects('PROGRESS_NODE_NOT_LESSON', () => ins('lesson_progress', { ...p, node_id: F.ch1 }));
    await rejects(1452, () => ins('lesson_progress', { ...p, node_id: F.c2l1 }));
    await ins('lesson_progress', p);
  });
  await test('time spent never goes down (out-of-order beacons)', async () => {
    await buy(F.s1, F.c1, 1000);
    const id = await ins('lesson_progress', { user_id: F.s1, course_id: F.c1, node_id: F.l1, time_spent_seconds: 300 });
    await q('UPDATE lesson_progress SET time_spent_seconds = 120 WHERE id = ?', [id]);
    eq(await val('SELECT time_spent_seconds FROM lesson_progress WHERE id = ?', [id]), 300);
  });
  await test('finishing every visible lesson completes the course', async () => {
    await buy(F.s1, F.c1, 1000);
    for (const l of [F.l1, F.l2]) await ins('lesson_progress', { user_id: F.s1, course_id: F.c1, node_id: l, status: 'COMPLETED' });
    eq(Number(await val('SELECT fn_course_progress(?, ?)', [F.s1, F.c1])), 66.67);
    await ins('lesson_progress', { user_id: F.s1, course_id: F.c1, node_id: F.l3, status: 'COMPLETED' });
    eq(Number(await val('SELECT fn_course_progress(?, ?)', [F.s1, F.c1])), 100);
    eq(await val('SELECT completed_at IS NOT NULL FROM enrollments WHERE user_id = ? AND course_id = ?', [F.s1, F.c1]), 1);
  });

  describe('orders and coupons');
  await test('draft course cannot be bought', async () => {
    await rejects('COURSE_NOT_PURCHASABLE', () => mkOrder(F.s1, F.c4, 800));
  });
  await test('unverified email cannot buy', async () => {
    await rejects('EMAIL_NOT_VERIFIED', () => mkOrder(F.sUnverified, F.c1, 1000));
  });
  await test('stale or fake price rejected', async () => {
    await rejects('PRICE_MISMATCH', () => mkOrder(F.s1, F.c1, 1));
    await rejects('TOTAL_MISMATCH', () => mkOrder(F.s1, F.c1, 1000, { total: 1 }));
  });
  await test('double-click "Buy" cannot open two pending orders', async () => {
    await mkOrder(F.s1, F.c1, 1000);
    await rejects(1062, () => mkOrder(F.s1, F.c1, 1000));
  });
  await test('already owned / own course', async () => {
    await buy(F.s1, F.c1, 1000);
    await rejects('ALREADY_ENROLLED', () => mkOrder(F.s1, F.c1, 1000));
    await rejects('OWN_COURSE', () => mkOrder(F.t2, F.c1, 1000));
  });
  await test('order number format and sequence', async () => {
    const a = await mkOrder(F.s1, F.c1, 1000);
    const b = await mkOrder(F.s2, F.c1, 1000);
    const [na, nb] = [await val('SELECT order_no FROM orders WHERE id = ?', [a]), await val('SELECT order_no FROM orders WHERE id = ?', [b])];
    assert(/^ORD-\d{4}-\d{6}$/.test(na), `bad order_no ${na}`);
    eq(Number(nb.slice(-6)), Number(na.slice(-6)) + 1, 'sequential');
  });
  await test('coupon validity: unknown, other course, expired, paused', async () => {
    await rejects('COUPON_NOT_FOUND', () => mkOrder(F.s1, F.c1, 1000, { coupon: 'NOPE' }));
    await rejects('COUPON_NOT_FOR_COURSE', () => mkOrder(F.s1, F.c1, 1000, { coupon: 'LASTONE', total: 900 }));
    await rejects('COUPON_EXPIRED', () => mkOrder(F.s1, F.c1, 1000, { coupon: 'OLDDEAL', total: 900 }));
    await rejects('COUPON_INACTIVE', () => mkOrder(F.s1, F.c1, 1000, { coupon: 'PAUSED', total: 900 }));
  });
  await test('typed code is normalised, discount recomputed, use reserved', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000, { coupon: ' ten ', total: 900 });
    const row = await one('SELECT discount_amount, coupon_id, coupon_code FROM orders WHERE id = ?', [o]);
    eq(row.discount_amount, '100.00'); eq(row.coupon_id, F.cp10); eq(row.coupon_code, 'TEN');
    eq(await val('SELECT status FROM coupon_redemptions WHERE order_id = ?', [o]), 'RESERVED');
    eq(await val('SELECT active_redemptions FROM coupons WHERE id = ?', [F.cp10]), 1);
  });
  await test('coupon that leaves less than the gateway minimum rejected', async () => {
    await rejects('ORDER_TOTAL_BELOW_GATEWAY_MIN', () => mkOrder(F.s1, F.c2, 500, { coupon: 'ALMOST', total: 5 }));
  });
  await test('same student cannot reuse a coupon', async () => {
    await buy(F.s1, F.c1, 1000, { coupon: 'PLATFORM20', total: 800 });
    await rejects('COUPON_ALREADY_USED', () => mkOrder(F.s1, F.c2, 500, { coupon: 'PLATFORM20', total: 400 }));
  });
  await test('last coupon use taken → exhausted', async () => {
    await mkOrder(F.s1, F.c2, 500, { coupon: 'LASTONE', total: 400 });
    await rejects('COUPON_EXHAUSTED', () => mkOrder(F.s2, F.c2, 500, { coupon: 'LASTONE', total: 400 }));
  });
  await test('expiry releases the coupon; not before expires_at', async () => {
    const o = await mkOrder(F.s1, F.c2, 500, { coupon: 'LASTONE', total: 400 });
    await rejects('ORDER_NOT_EXPIRED', () => upd('orders', o, { status: 'EXPIRED' }));
    await setSetting('order_ttl_minutes', 0);
    const o2 = await mkOrder(F.s2, F.c1, 1000, { coupon: 'TEN', total: 900 });
    await upd('orders', o2, { status: 'EXPIRED' });
    eq(await val('SELECT status FROM coupon_redemptions WHERE order_id = ?', [o2]), 'RELEASED');
    eq(await val('SELECT active_redemptions FROM coupons WHERE id = ?', [F.cp10]), 0);
  });
  await test('100 % coupon: paid at once, no payment row, access granted', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000, { coupon: 'FREE100', total: 0 });
    eq(await val('SELECT status FROM orders WHERE id = ?', [o]), 'PAID');
    eq((await enrollment(F.s1, F.c1)).status, 'ACTIVE');
    eq(await val('SELECT status FROM coupon_redemptions WHERE order_id = ?', [o]), 'REDEEMED');
    eq(await val('SELECT COUNT(*) FROM teacher_earnings WHERE order_id = ?', [o]), 0);
  });
  await test('used coupon terms are frozen; limit not below usage', async () => {
    await mkOrder(F.s1, F.c1, 1000, { coupon: 'TEN', total: 900 });
    await rejects('COUPON_IN_USE', () => upd('coupons', F.cp10, { discount_value: 50 }));
    await mkOrder(F.s2, F.c1, 1000, { coupon: 'TEN', total: 900 });
    await rejects('COUPON_LIMIT_BELOW_USAGE', () => upd('coupons', F.cp10, { max_redemptions: 1 }));
    await upd('coupons', F.cp10, { is_active: 0, ends_at: now(86400000) });
  });
  await test('who may create coupons (CA-03, A-06)', async () => {
    await rejects('COUPON_FORBIDDEN', () => ins('coupons', { code: 'X1X', course_id: null, discount_type: 'PERCENT', discount_value: 5, created_by_id: F.t1 }));
    await rejects('COUPON_FORBIDDEN', () => ins('coupons', { code: 'X2X', course_id: F.c1, discount_type: 'PERCENT', discount_value: 5, created_by_id: F.t2 }));
  });
  await test('orders are immutable and never deleted', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    await rejects('ORDER_IMMUTABLE', () => upd('orders', o, { total_amount: 1 }));
    await rejects('ORDER_NOT_PAID', () => upd('orders', o, { status: 'PAID' }));
    await rejects('ORDER_DELETE_FORBIDDEN', () => q('DELETE FROM orders WHERE id = ?', [o]));
  });

  describe('payments');
  await test('payment amount must equal the order total', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    await rejects('PAYMENT_AMOUNT_MISMATCH', () => startPayment(o, 999));
    const p = await startPayment(o, 1000);
    await rejects('PAYMENT_AMOUNT_MISMATCH', () => upd('payments', p, { status: 'VALIDATED', val_id: 'v', validated_amount: 900, validated_currency: 'BDT' }));
  });
  await test('no payment on an expired order', async () => {
    await setSetting('order_ttl_minutes', 0);
    const o = await mkOrder(F.s1, F.c1, 1000);
    await rejects('ORDER_EXPIRED', () => startPayment(o, 1000));
  });
  await test('confirmed payment: order paid, access, coupon, teacher shares, ledger, receipt', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000, { coupon: 'TEN', total: 900 });
    const p = await startPayment(o, 900);
    await upd('payments', p, { status: 'PENDING' });
    eq((await enrollment(F.s1, F.c1)), undefined, 'no access before confirmation (X-02)');
    await validate(p, { store_amount: 877.5 });
    eq(await val('SELECT status FROM orders WHERE id = ?', [o]), 'PAID');
    const e = await enrollment(F.s1, F.c1);
    eq(e.status, 'ACTIVE'); eq(e.source, 'PURCHASE'); eq(e.order_id, o);
    eq(await val('SELECT status FROM coupon_redemptions WHERE order_id = ?', [o]), 'REDEEMED');
    eq(await val("SELECT amount FROM teacher_earnings WHERE order_id = ? AND teacher_id = ?", [o, F.t1]), '630.00');
    eq(await val("SELECT amount FROM teacher_earnings WHERE order_id = ? AND teacher_id = ?", [o, F.t2]), '180.00');
    eq(await val("SELECT COUNT(*) FROM transaction_logs WHERE order_id = ?", [o]), 4, 'capture + fee + 2 earnings');
    eq(await val("SELECT amount FROM transaction_logs WHERE payment_id = ? AND txn_type = 'GATEWAY_FEE'", [p]), '22.50');
    eq(await val("SELECT COUNT(*) FROM outbox_events WHERE dedupe_key = ?", [`order_paid:${o}`]), 1);
  });
  await test('enrollment without a paid order is impossible (X-02)', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    await rejects('PURCHASE_NOT_PAID', () => ins('enrollments', { user_id: F.s1, course_id: F.c1, source: 'PURCHASE', order_id: o }));
  });
  await test('manual grant only by a platform admin (A-04)', async () => {
    await rejects('GRANT_FORBIDDEN', () => ins('enrollments', { user_id: F.s1, course_id: F.c1, source: 'MANUAL_GRANT', granted_by_id: F.t1, grant_reason: 'x' }));
    await ins('enrollments', { user_id: F.s1, course_id: F.c1, source: 'MANUAL_GRANT', granted_by_id: F.admin, grant_reason: 'scholarship' });
    await rejects('COURSE_NOT_FREE', () => ins('enrollments', { user_id: F.s2, course_id: F.c1, source: 'FREE' }));
    await ins('enrollments', { user_id: F.s2, course_id: F.c3, source: 'FREE' });
  });
  await test('paid twice (two tabs): second becomes DUPLICATE, order untouched', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    const p1 = await startPayment(o, 1000);
    const p2 = await startPayment(o, 1000);
    await validate(p1);
    await validate(p2);
    eq(await val('SELECT status FROM payments WHERE id = ?', [p2]), 'DUPLICATE');
    eq(await val('SELECT requires_review FROM payments WHERE id = ?', [p2]), 1);
    eq(await val("SELECT txn_type FROM transaction_logs WHERE payment_id = ?", [p2]), 'UNAPPLIED_PAYMENT_CAPTURED');
    eq(await val('SELECT COUNT(*) FROM v_payments_needing_review WHERE id = ?', [p2]), 1);
  });
  await test('risky payment held; release needs a reviewer; refusal is refundable', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    const p = await startPayment(o, 1000);
    await validate(p, { risk_level: 1 });
    eq(await val('SELECT status FROM payments WHERE id = ?', [p]), 'ON_HOLD');
    eq(await enrollment(F.s1, F.c1), undefined, 'no access while held');
    await rejects('REVIEW_REQUIRED', () => upd('payments', p, { status: 'VALIDATED' }));
    await upd('payments', p, { status: 'REJECTED', reviewed_by_id: F.admin, review_note: 'card flagged' });
    eq(await val("SELECT txn_type FROM transaction_logs WHERE payment_id = ?", [p]), 'UNAPPLIED_PAYMENT_CAPTURED');
    const r = await ins('refunds', { order_id: o, payment_id: p, amount: 1000, reason: 'refused after review', requested_by_id: F.admin });
    await upd('refunds', r, { status: 'COMPLETED', gateway_refund_ref: `R${tag()}` });
    eq(await val('SELECT status FROM orders WHERE id = ?', [o]), 'PENDING');
  });
  await test('held payment released by a reviewer grants access', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    const p = await startPayment(o, 1000);
    await validate(p, { risk_level: 1 });
    await upd('payments', p, { status: 'VALIDATED', reviewed_by_id: F.admin });
    eq(await val('SELECT status FROM orders WHERE id = ?', [o]), 'PAID');
    eq((await enrollment(F.s1, F.c1)).status, 'ACTIVE');
  });
  await test('late money for an expired order still pays it; coupon re-redeemed past its limit', async () => {
    await setSetting('order_ttl_minutes', 0.03); // ~2 s
    const o = await mkOrder(F.s1, F.c2, 500, { coupon: 'LASTONE', total: 400 });
    const p = await startPayment(o, 400);
    await sleep(2100);
    await upd('orders', o, { status: 'EXPIRED' });
    eq(await val('SELECT active_redemptions FROM coupons WHERE id = ?', [F.cpLast]), 0, 'released');
    await setSetting('order_ttl_minutes', 60);
    await mkOrder(F.s2, F.c2, 500, { coupon: 'LASTONE', total: 400 }); // someone else takes the last use
    await validate(p);                                                 // then the late money arrives
    eq(await val('SELECT status FROM orders WHERE id = ?', [o]), 'PAID');
    eq((await enrollment(F.s1, F.c2)).status, 'ACTIVE');
    eq(await val('SELECT status FROM coupon_redemptions WHERE order_id = ?', [o]), 'REDEEMED');
    eq(await val('SELECT active_redemptions FROM coupons WHERE id = ?', [F.cpLast]), 2, 'money is never refused');
  });
  await test('late money after the student bought again becomes DUPLICATE', async () => {
    await setSetting('order_ttl_minutes', 0.03);
    const o1 = await mkOrder(F.s1, F.c1, 1000);
    const p1 = await startPayment(o1, 1000);
    await sleep(2100);
    await upd('orders', o1, { status: 'EXPIRED' });
    await setSetting('order_ttl_minutes', 60);
    await buy(F.s1, F.c1, 1000);
    await validate(p1);
    eq(await val('SELECT status FROM payments WHERE id = ?', [p1]), 'DUPLICATE');
    eq(await val('SELECT status FROM orders WHERE id = ?', [o1]), 'EXPIRED');
  });
  await test('gateway said FAILED, then VALID: success wins', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    const p = await startPayment(o, 1000);
    await upd('payments', p, { status: 'FAILED', failure_reason: 'timeout' });
    await validate(p);
    eq(await val('SELECT status FROM orders WHERE id = ?', [o]), 'PAID');
  });
  await test('captured payments are final and never deleted', async () => {
    const { payment } = await buy(F.s1, F.c1, 1000);
    await rejects('PAYMENT_FINAL', () => upd('payments', payment, { status: 'FAILED' }));
    await rejects('PAYMENT_DELETE_FORBIDDEN', () => q('DELETE FROM payments WHERE id = ?', [payment]));
  });
  await test('same IPN twice is stored once; raw payload is frozen', async () => {
    const ev = { event_type: 'IPN', tran_id: 'T1', dedupe_key: 'a'.repeat(64), payload: { status: 'VALID' } };
    await ins('payment_gateway_events', ev);
    await rejects(1062, () => ins('payment_gateway_events', ev));
    const id = await val('SELECT id FROM payment_gateway_events WHERE dedupe_key = ?', ['a'.repeat(64)]);
    await q("UPDATE payment_gateway_events SET processing_outcome = 'PROCESSED', processed_at = ? WHERE id = ?", [now(), id]);
    await rejects('LOG_APPEND_ONLY', () => q("UPDATE payment_gateway_events SET payload = JSON_OBJECT('status','FAILED') WHERE id = ?", [id]));
  });

  describe('refunds');
  await test('refunds never exceed what was paid, counting open requests', async () => {
    const { order, payment } = await buy(F.s1, F.c1, 1000);
    await ins('refunds', { order_id: order, payment_id: payment, amount: 600, reason: 'r', requested_by_id: F.admin });
    await rejects('REFUND_EXCEEDS_PAID', () => ins('refunds', { order_id: order, payment_id: payment, amount: 500, reason: 'r', requested_by_id: F.admin }));
  });
  await test('partial then full refund: statuses, exact share reversal, access revoked', async () => {
    const { order, payment } = await buy(F.s1, F.c1, 1000);
    const r1 = await ins('refunds', { order_id: order, payment_id: payment, amount: 333.33, reason: 'partial', revoke_access: 0, requested_by_id: F.admin });
    await upd('refunds', r1, { status: 'COMPLETED', gateway_refund_ref: `R${tag()}` });
    eq(await val('SELECT status FROM orders WHERE id = ?', [order]), 'PARTIALLY_REFUNDED');
    eq((await enrollment(F.s1, F.c1)).status, 'ACTIVE');
    const r2 = await ins('refunds', { order_id: order, payment_id: payment, amount: 666.67, reason: 'rest', requested_by_id: F.admin });
    await upd('refunds', r2, { status: 'COMPLETED', gateway_refund_ref: `R${tag()}` });
    eq(await val('SELECT status FROM orders WHERE id = ?', [order]), 'REFUNDED');
    eq(await val('SELECT refunded_amount FROM orders WHERE id = ?', [order]), '1000.00');
    eq(await val('SELECT SUM(amount) FROM teacher_earnings WHERE order_id = ? AND teacher_id = ?', [order, F.t1]), '0.00', 'no cents left');
    eq((await enrollment(F.s1, F.c1)).status, 'REVOKED');
  });
  await test('refund window (decision #4) and override', async () => {
    const { order, payment } = await buy(F.s1, F.c1, 1000);
    await setSetting('refund_window_days', 0);
    await sleep(5);
    await rejects('REFUND_WINDOW_CLOSED', () => ins('refunds', { order_id: order, payment_id: payment, amount: 100, reason: 'late', requested_by_id: F.admin }));
    await rejects(3819, () => ins('refunds', { order_id: order, payment_id: payment, amount: 100, reason: 'late', override_window: 1, requested_by_id: F.admin }));
    await ins('refunds', { order_id: order, payment_id: payment, amount: 100, reason: 'late', override_window: 1, override_reason: 'goodwill', requested_by_id: F.admin });
  });
  await test('completed refund needs its reference', async () => {
    const { order, payment } = await buy(F.s1, F.c1, 1000);
    const r = await ins('refunds', { order_id: order, payment_id: payment, amount: 100, reason: 'r', requested_by_id: F.admin });
    await rejects('REFUND_REF_REQUIRED', () => upd('refunds', r, { status: 'COMPLETED' }));
  });
  await test('refunded_amount cannot be edited by hand', async () => {
    const { order } = await buy(F.s1, F.c1, 1000);
    await rejects('REFUND_TOTAL_MISMATCH', () => upd('orders', order, { refunded_amount: 100 }));
  });
  await test('buying again after a refund reactivates the same enrollment', async () => {
    const { order, payment } = await buy(F.s1, F.c1, 1000);
    const id1 = (await enrollment(F.s1, F.c1)).id;
    const r = await ins('refunds', { order_id: order, payment_id: payment, amount: 1000, reason: 'r', requested_by_id: F.admin });
    await upd('refunds', r, { status: 'COMPLETED', gateway_refund_ref: `R${tag()}` });
    await buy(F.s1, F.c1, 1000);
    const e = await enrollment(F.s1, F.c1);
    eq(e.id, id1); eq(e.status, 'ACTIVE');
  });
  await test('refunding a duplicate leaves the order and access alone', async () => {
    const o = await mkOrder(F.s1, F.c1, 1000);
    const p1 = await startPayment(o, 1000); const p2 = await startPayment(o, 1000);
    await validate(p1); await validate(p2);
    const r = await ins('refunds', { order_id: o, payment_id: p2, amount: 1000, reason: 'paid twice', requested_by_id: F.admin });
    await upd('refunds', r, { status: 'COMPLETED', gateway_refund_ref: `R${tag()}` });
    eq(await val('SELECT status FROM orders WHERE id = ?', [o]), 'PAID');
    eq((await enrollment(F.s1, F.c1)).status, 'ACTIVE');
    eq(await val("SELECT txn_type FROM transaction_logs WHERE refund_id = ?", [r]), 'UNAPPLIED_PAYMENT_REFUNDED');
  });

  describe('teacher money');
  await test('revenue shares: no overlap per teacher, total ≤ 100 %, teachers only', async () => {
    await rejects('REVENUE_SHARE_OVERLAP', () => ins('course_revenue_shares', { course_id: F.c1, teacher_id: F.t1, share_percent: 10, effective_from: '2024-01-01 00:00:00', set_by_id: F.admin }));
    await ins('course_teachers', { course_id: F.c1, user_id: F.t3, added_by_id: F.t1 });
    await rejects('REVENUE_SHARE_OVER_100', () => ins('course_revenue_shares', { course_id: F.c1, teacher_id: F.t3, share_percent: 15, effective_from: '2024-01-01 00:00:00', set_by_id: F.admin }));
    await rejects('REVENUE_SHARE_NOT_A_TEACHER', () => ins('course_revenue_shares', { course_id: F.c2, teacher_id: F.t3, share_percent: 5, effective_from: '2024-01-01 00:00:00', set_by_id: F.admin }));
  });
  await test('changing a rate = close the old row, add a new one', async () => {
    const id = await val('SELECT id FROM course_revenue_shares WHERE course_id = ? AND teacher_id = ?', [F.c1, F.t1]);
    await rejects('REVENUE_SHARE_IMMUTABLE', () => upd('course_revenue_shares', id, { share_percent: 60 }));
    const cut = now(-86400000);
    await upd('course_revenue_shares', id, { effective_to: cut });
    await ins('course_revenue_shares', { course_id: F.c1, teacher_id: F.t1, share_percent: 60, effective_from: cut, set_by_id: F.admin });
    const { order } = await buy(F.s1, F.c1, 1000);
    eq(await val('SELECT share_percent FROM teacher_earnings WHERE order_id = ? AND teacher_id = ?', [order, F.t1]), '60.00');
  });
  await test('earnings ledger is immutable; one SALE per order per teacher', async () => {
    const { order } = await buy(F.s1, F.c1, 1000);
    const e = await val('SELECT id FROM teacher_earnings WHERE order_id = ? AND teacher_id = ?', [order, F.t1]);
    await rejects('EARNINGS_IMMUTABLE', () => q('UPDATE teacher_earnings SET amount = 1 WHERE id = ?', [e]));
    await rejects(1062, () => ins('teacher_earnings', { teacher_id: F.t1, course_id: F.c1, order_id: order, entry_type: 'SALE', base_amount: 1000, amount: 700 }));
    await rejects('EARNING_ADJUSTMENT_FORBIDDEN', () => ins('teacher_earnings', { teacher_id: F.t1, course_id: F.c1, entry_type: 'ADJUSTMENT', base_amount: 0, amount: 50, note: 'bonus', created_by_id: F.t1 }));
  });
  await test('payout ≤ balance; cancelling reverses it in the ledger', async () => {
    await buy(F.s1, F.c1, 1000);
    await rejects('PAYOUT_EXCEEDS_BALANCE', () => ins('teacher_payouts', { teacher_id: F.t1, amount: 701, method: 'BKASH', paid_at: now(), recorded_by_id: F.admin }));
    const p = await ins('teacher_payouts', { teacher_id: F.t1, amount: 700, method: 'BKASH', paid_at: now(), recorded_by_id: F.admin });
    eq(await val('SELECT balance FROM v_teacher_balances WHERE teacher_id = ?', [F.t1]), '0.00');
    await upd('teacher_payouts', p, { status: 'CANCELLED', cancel_reason: 'bounced' });
    eq(await val('SELECT balance FROM v_teacher_balances WHERE teacher_id = ?', [F.t1]), '700.00');
    eq(await val("SELECT -balance FROM v_ledger_balances WHERE account = 'TEACHER_PAYABLE' AND teacher_id = ?", [F.t1]), '700.00');
  });

  describe('transaction log and audit');
  await test('ledger is append-only and always balances', async () => {
    const { order, payment } = await buy(F.s1, F.c1, 1000);
    const r = await ins('refunds', { order_id: order, payment_id: payment, amount: 250, reason: 'r', requested_by_id: F.admin });
    await upd('refunds', r, { status: 'COMPLETED', gateway_refund_ref: `R${tag()}` });
    eq(await val('SELECT SUM(balance) FROM v_ledger_balances'), '0.00', 'debits = credits');
    for (const row of await q('SELECT * FROM v_ledger_reconciliation')) eq(row.operational, row.ledger, row.check_name);
    const id = await val('SELECT id FROM transaction_logs WHERE order_id = ? LIMIT 1', [order]);
    await rejects('LEDGER_APPEND_ONLY', () => q('UPDATE transaction_logs SET amount = 1 WHERE id = ?', [id]));
    await rejects('LEDGER_APPEND_ONLY', () => q('DELETE FROM transaction_logs WHERE id = ?', [id]));
  });
  await test('audit row: only changed columns, actor, request, course', async () => {
    await actor(F.t1);
    await q("SET @app_action = 'PRICE_CHANGED', @app_reason = 'eid sale'");
    await upd('courses', F.c1, { price: 1200 });
    const a = await one("SELECT * FROM audit_logs WHERE table_name = 'courses' AND row_id = ? ORDER BY id DESC LIMIT 1", [F.c1]);
    eq(a.operation, 'UPDATE'); eq(a.actor_type, 'USER'); eq(a.actor_user_id, F.t1); eq(a.app_action, 'PRICE_CHANGED');
    eq(a.course_id, F.c1); eq(a.reason, 'eid sale');
    const cols = typeof a.changed_columns === 'string' ? JSON.parse(a.changed_columns) : a.changed_columns;
    eq(JSON.stringify(cols), '["price"]');
  });
  await test('edits without app context are flagged DB_DIRECT', async () => {
    await q('SET @app_actor_id = NULL, @app_source = NULL');
    await upd('courses', F.c1, { subtitle: 'console edit' });
    eq(await val("SELECT actor_type FROM audit_logs WHERE table_name = 'courses' AND row_id = ? ORDER BY id DESC LIMIT 1", [F.c1]), 'DB_DIRECT');
  });
  await test('password hash never reaches the audit log', async () => {
    await upd('users', F.s2, { password_hash: '$argon2id$secret' });
    const a = await one("SELECT * FROM audit_logs WHERE table_name = 'users' AND row_id = ? ORDER BY id DESC LIMIT 1", [F.s2]);
    const all = JSON.stringify(a);
    assert(!all.includes('secret'), 'hash leaked'); assert(all.includes('[REDACTED]'), 'not redacted');
  });
  await test('soft delete / restore are named; no row for no-op updates', async () => {
    await q('CALL sp_soft_delete_node(?, ?)', [F.l2, F.t1]);
    await q('CALL sp_restore_node(?, ?)', [F.l2, F.admin]);
    const ops = (await q("SELECT operation FROM audit_logs WHERE table_name = 'content_nodes' AND row_id = ? ORDER BY id", [F.l2])).map((r) => r.operation);
    assert(ops.includes('SOFT_DELETE') && ops.includes('RESTORE'), `ops ${ops}`);
    const before = await val('SELECT COUNT(*) FROM audit_logs');
    await upd('courses', F.c1, {}); // only updated_at
    eq(await val('SELECT COUNT(*) FROM audit_logs'), before);
  });
  await test('CA-04: course history includes content, coupons and orders of the course', async () => {
    await mkNode(F.c1, F.ch1, 'LESSON', 'h0');
    await mkOrder(F.s1, F.c1, 1000, { coupon: 'TEN', total: 900 });
    const tables = (await q('SELECT DISTINCT table_name FROM audit_logs WHERE course_id = ?', [F.c1])).map((r) => r.table_name);
    for (const t of ['content_nodes', 'orders', 'coupon_redemptions']) assert(tables.includes(t), `missing ${t}`);
  });
  await test('logs are append-only; purge only with the retention flag', async () => {
    const id = await val('SELECT id FROM audit_logs LIMIT 1');
    await rejects('LOG_APPEND_ONLY', () => q('UPDATE audit_logs SET reason = ? WHERE id = ?', ['x', id]));
    await rejects('LOG_APPEND_ONLY', () => q('DELETE FROM audit_logs WHERE id = ?', [id]));
    await ins('auth_events', { event_type: 'LOGIN_FAILED', success: 0, email_attempted: 'x@y.bd' });
    await rejects('LOG_APPEND_ONLY', () => q("DELETE FROM auth_events WHERE email_attempted = 'x@y.bd'"));
    await q('SET @app_allow_log_purge = 1');
    await q("DELETE FROM auth_events WHERE email_attempted = 'x@y.bd'");
    await q('SET @app_allow_log_purge = NULL');
  });

  // ---------------------------------------------------------------- concurrency
  describe('concurrency');
  {
    const name = 'two buyers race for the last coupon use: one wins, one gets COUPON_EXHAUSTED';
    const a = await mysql.createConnection({ uri: DB_URL, dateStrings: true });
    const b = await mysql.createConnection({ uri: DB_URL, dateStrings: true });
    try {
      for (const c of [a, b]) { await c.query("SET time_zone = '+00:00'"); await actor(F.admin, 'test', c); await c.query('START TRANSACTION'); }
      await ins('orders', { user_id: F.s1, course_id: F.c2, list_price: 500, total_amount: 400, coupon_code: 'LASTONE' }, a);
      const raceB = ins('orders', { user_id: F.s2, course_id: F.c2, list_price: 500, total_amount: 400, coupon_code: 'LASTONE' }, b)
        .then(() => 'ok', (e) => e.message);
      await sleep(300);
      await a.query('COMMIT');
      const outcome = await raceB;
      await b.query('ROLLBACK');
      assert(String(outcome).startsWith('COUPON_EXHAUSTED:'), `B got ${outcome}`);
      results.pass++; process.stdout.write('.');
    } catch (e) { results.fail++; results.failures.push(`concurrency › ${name}\n    ${e.message}`); process.stdout.write('F'); }
    finally { await a.end(); await b.end(); }
  }

  console.log(`\n\n${results.pass} passed, ${results.fail} failed`);
  if (results.failures.length) console.log('\n' + results.failures.join('\n\n'));
  await db.end();
  process.exit(results.fail ? 1 : 0);
}

run().catch(async (e) => { console.error('\nFixture / runner error:', e.message); await db.end(); process.exit(2); });
