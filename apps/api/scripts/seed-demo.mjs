// Demo data for local development (not for staging/prod). Needs: docker services, the API running
// (`pnpm dev`, which also builds dist/), then: `pnpm --filter @shikhi/api seed:demo`.
// Users are created with Prisma (no endpoint creates admins); everything else goes through the real API,
// so every DB rule, audit row and outbox event is the same as a real user's.
// Re-running is safe: it stops if the demo admin already exists.
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createPrismaClient, withSystem } = require('@shikhi/db')
const { hashPassword } = require('../dist/modules/auth/password.js')
const { S3ObjectStorage } = require('../dist/ports/object-storage.js')
const { loadEnv } = require('../dist/config/env.js')

const env = loadEnv()
if (env.NODE_ENV === 'production') throw new Error('seed-demo refuses to run in production')
const API = `${env.API_PUBLIC_URL}/api/v1`
const PASSWORD = 'shikhi-demo-2026'
const prisma = createPrismaClient(env.DATABASE_URL)

const doc = (...paras) => ({
  type: 'doc',
  content: paras.map((p) =>
    p.startsWith('## ')
      ? { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: p.slice(3) }] }
      : p.startsWith('- ')
        ? {
            type: 'bulletList',
            content: p
              .split('\n')
              .map((li) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: li.slice(2) }] }] })),
          }
        : { type: 'paragraph', content: [{ type: 'text', text: p }] },
  ),
})

async function call(method, path, { token, body, idem } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...(idem && { 'idempotency-key': crypto.randomUUID() }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) : null
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`)
  return json
}
const login = async (email) => (await call('POST', '/auth/login', { body: { email, password: PASSWORD } })).accessToken

// Tiny but valid files: a one-page PDF and a 1×1 PNG.
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 40 70 Td (Shikhi practice sheet) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF',
)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

async function upload(token, courseId, kind, filename, mimeType, bytes) {
  const { assetId, upload } = await call('POST', '/media/uploads', { token, body: { courseId, kind, filename, mimeType, sizeBytes: bytes.length } })
  const form = new FormData()
  for (const [k, v] of Object.entries(upload.post.fields)) form.append(k, v)
  form.append('file', new Blob([bytes], { type: mimeType }), filename)
  const s3 = await fetch(upload.post.url, { method: 'POST', body: form })
  if (!s3.ok) throw new Error(`S3 upload ${s3.status} ${await s3.text()}`)
  await call('POST', `/media/uploads/${assetId}/complete`, { token, body: {} })
  return assetId
}

const users = {
  admin: { email: 'admin@shikhi.example', fullName: 'Imran Chowdhury', role: 'PLATFORM_ADMIN', preferredLocale: 'en' },
  nusrat: { email: 'nusrat@shikhi.example', fullName: 'Nusrat Jahan', role: 'TEACHER', bio: 'Spoken English coach with 8 years of classroom and online teaching.', preferredLocale: 'en' },
  tanvir: { email: 'tanvir@shikhi.example', fullName: 'Tanvir Ahmed', role: 'TEACHER', bio: 'বাংলা সাহিত্যের শিক্ষক; ব্যাকরণ সহজ করে শেখান।', preferredLocale: 'en' },
  rafiq: { email: 'rafiq@shikhi.example', fullName: 'Rafiq Hasan', role: 'TEACHER', bio: 'Software engineer and mentor. Teaches programming from zero.', preferredLocale: 'en' },
  maliha: { email: 'maliha@shikhi.example', fullName: 'Maliha Rahman', role: 'TEACHER', bio: 'এসএসসি ও এইচএসসি গণিতের শিক্ষক।', preferredLocale: 'en' },
  ayesha: { email: 'ayesha@email.com', fullName: 'Ayesha Rahman', role: 'STUDENT', preferredLocale: 'en' },
  imran: { email: 'imran.h@email.com', fullName: 'Imran Hossain', role: 'STUDENT', preferredLocale: 'en' },
  farhana: { email: 'farhana@email.com', fullName: 'Farhana Akter', role: 'STUDENT', preferredLocale: 'en' },
  mahfuz: { email: 'mahfuz@email.com', fullName: 'Mahfuz Alam', role: 'STUDENT', preferredLocale: 'en' },
}

const COURSES = [
  {
    by: 'nusrat',
    title: 'Spoken English Foundations',
    language: 'en',
    price: 1500,
    subtitle: 'Speak clearly and confidently in everyday situations.',
    overview: doc(
      'A practical course for learners who understand English but freeze when they have to speak.',
      '## What you will learn',
      '- Pronounce English vowels and consonants clearly\n- Hold a short conversation about everyday topics\n- Use polite phrases at work and in shops',
    ),
    chapters: [
      ['Getting started', [['Welcome to the course', 'TEXT', true], ['How this course works', 'TEXT', true], ['Warm-up quiz', 'QUIZ']]],
      ['Sounds and rhythm', [['Short and long vowels', 'TEXT'], ['Vowel chart', 'PDF'], ['Mouth positions', 'IMAGE'], ['Vowel quiz', 'QUIZ']]],
      ['Everyday conversations', [['Greetings and small talk', 'TEXT'], ['At the shop', 'TEXT']]],
    ],
  },
  {
    by: 'tanvir',
    title: 'বাংলা ব্যাকরণ ও রচনা',
    language: 'en',
    price: 1200,
    subtitle: 'ব্যাকরণের মূল নিয়ম আর ভালো রচনা লেখার কৌশল।',
    overview: doc('এই কোর্সে বাংলা ব্যাকরণের মূল বিষয়গুলো সহজ উদাহরণসহ শেখানো হয়েছে।', '## যা শিখবেন', '- সন্ধি ও সমাস\n- কারক ও বিভক্তি\n- রচনা ও অনুচ্ছেদ লেখা'),
    chapters: [
      ['শুরু', [['কোর্স পরিচিতি', 'TEXT', true], ['প্রাথমিক যাচাই', 'QUIZ']]],
      ['সন্ধি', [['স্বরসন্ধি', 'TEXT'], ['ব্যঞ্জনসন্ধি', 'TEXT'], ['সন্ধি অনুশীলন', 'PDF']]],
    ],
  },
  {
    by: 'rafiq',
    title: 'Python for Beginners',
    language: 'en',
    price: 2500,
    subtitle: 'Write your first real programs, step by step.',
    overview: doc('No experience needed. You will install Python, write small programs and understand how they work.', '## Course plan', '- Variables and types\n- Conditions and loops\n- Functions and small projects'),
    chapters: [
      ['Setup', [['Installing Python', 'TEXT', true], ['Your first program', 'TEXT']]],
      ['Basics', [['Variables', 'TEXT'], ['Cheat sheet', 'PDF'], ['Basics quiz', 'QUIZ']]],
    ],
  },
  {
    by: 'maliha',
    title: 'এসএসসি উচ্চতর গণিত',
    language: 'en',
    price: 1800,
    subtitle: 'বোর্ড পরীক্ষার জন্য ধাপে ধাপে প্রস্তুতি।',
    overview: doc('এসএসসি উচ্চতর গণিতের প্রতিটি অধ্যায় উদাহরণ ও অনুশীলনীসহ।'),
    chapters: [['সেট ও ফাংশন', [['সেটের ধারণা', 'TEXT', true], ['ফাংশন', 'TEXT'], ['অধ্যায় যাচাই', 'QUIZ']]]],
  },
  {
    by: 'nusrat',
    title: 'Digital Marketing Basics',
    language: 'en',
    price: 0,
    subtitle: 'A free short course on reaching customers online.',
    overview: doc('A free introduction to social media pages, simple ads and measuring results.'),
    chapters: [['Introduction', [['What is digital marketing?', 'TEXT', true], ['Choosing a channel', 'TEXT']]]],
  },
]

async function buildCourse(spec, tokens) {
  const tk = tokens[spec.by]
  const course = await call('POST', '/courses', { token: tk, body: { title: spec.title, language: spec.language, subtitle: spec.subtitle, overview: spec.overview } })
  let ci = 0
  for (const [chTitle, items] of spec.chapters) {
    const ch = await call('POST', '/nodes', { token: tk, body: { courseId: course.id, parentId: null, nodeType: 'CHAPTER', title: chTitle, sortKey: `a${ci++}` } })
    let li = 0
    for (const [title, kind, free] of items) {
      const node = await call('POST', '/nodes', {
        token: tk,
        body: { courseId: course.id, parentId: ch.id, nodeType: kind === 'QUIZ' ? 'QUIZ' : 'LESSON', title, sortKey: `a${li++}` },
      })
      if (kind === 'QUIZ') {
        const qs = spec.language === 'bn'
          ? [['২ + ২ = ?', [['৪', true], ['৫', false], ['৩', false]]], ['বাংলাদেশের রাজধানী কোনটি?', [['ঢাকা', true], ['চট্টগ্রাম', false]]]]
          : [['Which word has a long vowel?', [['sheep', true], ['ship', false], ['shop', false]]], ['Pick the polite request.', [['Could you help me, please?', true], ['Help me.', false]]]]
        let qi = 0
        for (const [prompt, opts] of qs)
          await call('POST', `/quizzes/${node.quizId}/questions`, {
            token: tk,
            body: { questionType: 'SINGLE_CHOICE', prompt: doc(prompt), points: 1, sortKey: `a${qi++}`, options: opts.map(([label, isCorrect], i) => ({ label, isCorrect, sortKey: `a${i}` })) },
          })
      } else {
        const body = { title, contentKind: kind, estimatedMinutes: 5 + ((li * 3) % 10) }
        if (kind === 'TEXT') body.body = doc(`${title}.`, spec.language === 'bn' ? 'এই পাঠে মূল ধারণাটি উদাহরণসহ ব্যাখ্যা করা হয়েছে। মনোযোগ দিয়ে পড়ুন এবং নিজে অনুশীলন করুন।' : 'This lesson explains the key idea with short examples. Read it, then try the practice at the end on your own.', spec.language === 'bn' ? '- মূল কথা মনে রাখুন\n- উদাহরণ নিজে লিখুন' : '- Read the examples aloud\n- Write two sentences of your own')
        if (kind === 'PDF') body.mediaAssetId = await upload(tk, course.id, 'PDF', 'practice-sheet.pdf', 'application/pdf', PDF)
        if (kind === 'IMAGE') body.mediaAssetId = await upload(tk, course.id, 'IMAGE', 'chart.png', 'image/png', PNG)
        await call('POST', `/nodes/${node.id}/draft`, { token: tk, body })
      }
      if (free) await call('PATCH', `/nodes/${node.id}`, { token: tk, body: { lockVersion: node.lockVersion, isFreePreview: true } })
      await call('POST', `/nodes/${node.id}/publish`, { token: tk, body: {} })
    }
    await call('POST', `/nodes/${ch.id}/publish`, { token: tk, body: {} })
  }
  const fresh = await call('GET', `/studio/courses/${course.id}`, { token: tk })
  if (spec.price) await call('PATCH', `/courses/${course.id}`, { token: tokens.admin, body: { lockVersion: fresh.lockVersion, price: spec.price } })
  await call('POST', `/courses/${course.id}/publish`, { token: tk, body: {} })
  return course
}

/** Buys through the stub gateway's hosted page, exactly as a browser would (Pay posts the success form). */
async function buy(token, course) {
  const order = await call('POST', '/orders', { token, idem: true, body: { courseId: course.id, expectedPrice: course.price } })
  if (order.status === 'PAID') return order
  const { gatewayUrl } = await call('POST', `/orders/${order.id}/pay`, { token, idem: true, body: {} })
  const page = await (await fetch(gatewayUrl)).text()
  const form = page.split('<form')[1]
  const action = /action="([^"]+)"/.exec(form)[1]
  const fields = new URLSearchParams([...form.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]))
  await fetch(new URL(action, gatewayUrl), { method: 'POST', body: fields, redirect: 'manual' })
  return order
}

async function stubGateway(sslcommerz) {
  const key = 'payment_methods'
  const row = await prisma.platformSetting.findUnique({ where: { key } })
  const value = { ...row?.value, sslcommerz }
  await withSystem(prisma, 'seed-demo', (tx) => tx.platformSetting.upsert({ where: { key }, create: { key, value }, update: { value } }))
}

async function main() {
  if (await prisma.user.findFirst({ where: { emailNormalized: users.admin.email } })) {
    console.log('Demo data already present (admin@shikhi.example exists). Nothing to do.')
    return
  }
  await new S3ObjectStorage(env).ensureBucket()
  const passwordHash = await hashPassword(PASSWORD)
  // Staff start with their role's menu permissions (templates are written by the API on start).
  const templates = Object.fromEntries((await prisma.roleTemplate.findMany()).map((t) => [t.role, t]))
  if (!templates.ADMIN || !templates.TEACHER) throw new Error('No permission templates yet: start the API once, then seed again')
  const ids = {}
  for (const [key, u] of Object.entries(users)) {
    const t = templates[u.role === 'PLATFORM_ADMIN' ? 'ADMIN' : u.role]
    // Nusrat is the demo teacher who was given pricing and coupons (off by default).
    const extra = key === 'nusrat' ? ['view', 'setPrice', 'create', 'update'].map((a) => `studio.pricing.${a}`) : []
    const access = t && { permissions: [...new Set([...t.keys, ...extra])], permissionsFrom: t.version, permissionsChangedAt: new Date() }
    const row = await withSystem(prisma, 'seed-demo', (tx) =>
      tx.user.create({ data: { ...u, ...access, passwordHash, emailVerifiedAt: new Date(), passwordChangedAt: new Date() } }),
    )
    ids[key] = row.id
  }
  const tokens = {}
  for (const key of Object.keys(users)) tokens[key] = await login(users[key].email)

  const courses = []
  for (const spec of COURSES) {
    const c = await buildCourse(spec, tokens)
    courses.push({ ...c, price: spec.price })
    console.log(`course: ${spec.title}`)
  }
  // Rafiq co-teaches Spoken English (CA-01).
  await call('POST', `/courses/${courses[0].id}/teachers`, { token: tokens.nusrat, body: { userId: ids.rafiq } })
  // A draft course for the studio.
  await call('POST', '/courses', { token: tokens.rafiq, body: { title: 'Web Design with HTML & CSS', language: 'en', subtitle: 'Draft — not published yet.' } })

  // Purchases through the payment flow, free enrollment, and some progress.
  // The stub gateway is on only while the seed buys: anyone could "pay" with it (D-059).
  await stubGateway(true)
  try {
    for (const [who, idx] of [['ayesha', 0], ['ayesha', 2], ['imran', 1], ['farhana', 0], ['farhana', 3], ['mahfuz', 2], ['ayesha', 4]])
      await buy(tokens[who], courses[idx])
  } finally {
    await stubGateway(false)
  }
  const outline = await call('GET', `/me/courses/${courses[0].id}/progress`, { token: tokens.ayesha })
  const lessons = []
  const walk = (ns) => ns.forEach((n) => (n.nodeType === 'LESSON' && lessons.push(n.id), walk(n.children ?? [])))
  walk(outline.tree)
  for (const id of lessons.slice(0, 3)) await call('PUT', `/me/progress/${id}`, { token: tokens.ayesha, body: { completed: true, timeSpentSeconds: 240 } })

  console.log(`\nDone. Every demo account uses the password: ${PASSWORD}`)
  for (const u of Object.values(users)) console.log(`  ${u.role.padEnd(15)} ${u.email}`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
