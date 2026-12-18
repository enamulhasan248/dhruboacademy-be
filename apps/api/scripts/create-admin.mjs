// Creates a PLATFORM_ADMIN (no endpoint creates admins). Safe in production: this is how the first admin is made.
// The temporary password is printed once; it expires in 72 h and must be changed at first login (T-01 rules).
// Optional env: ROLE=TEACHER makes a teacher instead; PASSWORD=<chosen> sets that password (no forced change);
// SUPER=1 makes a Super Admin (W3-32…35; the only way to get one), or promotes an existing admin.
// Admins and teachers start with their role's permission template (menu permissions).
//   VPS:   docker compose run --rm api node scripts/create-admin.mjs <email> "<Full Name>"
//   local: node --env-file=.env scripts/create-admin.mjs <email> "<Full Name>"   (needs `pnpm build` once)
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createPrismaClient, withSystem, Prisma } = require('@shikhi/db')
const { hashPassword, tempPassword, passwordProblem } = require('../dist/modules/auth/password.js')
const { loadEnv } = require('../dist/config/env.js')

const TEMP_PASSWORD_HOURS = 72 // same as users.service.ts

const [email = '', fullName = '', preferredLocale = 'en'] = process.argv.slice(2).map((a) => a.trim())
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !fullName || fullName.length > 120 || preferredLocale !== 'en') {
  console.error('Usage: node scripts/create-admin.mjs <email> "<Full Name>"')
  process.exit(2)
}
const role = process.env.ROLE || 'PLATFORM_ADMIN'
const chosen = process.env.PASSWORD
const isSuperAdmin = process.env.SUPER === '1'
if (!['PLATFORM_ADMIN', 'TEACHER'].includes(role) || (isSuperAdmin && role !== 'PLATFORM_ADMIN')) {
  console.error('ROLE must be PLATFORM_ADMIN or TEACHER (SUPER=1 needs PLATFORM_ADMIN)')
  process.exit(2)
}
// TOO_COMMON is allowed: the operator picked it on purpose (the length rules still apply)
const problem = chosen && passwordProblem(chosen, email)
if (problem && problem !== 'TOO_COMMON') {
  console.error(`PASSWORD rejected: ${problem}`)
  process.exit(2)
}

const prisma = createPrismaClient(loadEnv().DATABASE_URL)
try {
  // same normalisation as users.service.ts normalizeEmail; the DB trigger fills email_normalized
  const existing = await prisma.user.findUnique({ where: { emailNormalized: email.toLowerCase() } })
  if (existing && isSuperAdmin && existing.role === 'PLATFORM_ADMIN') {
    await withSystem(prisma, 'create-admin', (tx) =>
      tx.user.update({ where: { id: existing.id }, data: { isSuperAdmin: true, permissions: Prisma.DbNull, permissionsFrom: null } }),
    )
    console.log(`${email} is now a Super Admin.`)
  } else if (existing) {
    console.error(`A user with ${email} already exists. Nothing changed.`)
    process.exitCode = 1
  } else {
    // Super admins hold every permission implicitly; others copy their template (made by the API on start).
    const template = isSuperAdmin
      ? null
      : await prisma.roleTemplate.findUnique({ where: { role: role === 'TEACHER' ? 'TEACHER' : 'ADMIN' } })
    const password = chosen || tempPassword()
    const passwordHash = await hashPassword(password)
    const expiresAt = new Date(Date.now() + TEMP_PASSWORD_HOURS * 3600_000)
    const user = await withSystem(prisma, 'create-admin', (tx) =>
      tx.user.create({
        data: {
          email,
          fullName,
          preferredLocale,
          role,
          passwordHash,
          emailVerifiedAt: new Date(), // created by the operator, who vouches for the address
          isSuperAdmin,
          ...(template && { permissions: template.keys, permissionsFrom: template.version, permissionsChangedAt: new Date() }),
          ...(chosen
            ? { passwordChangedAt: new Date() }
            : { mustChangePassword: true, tempPasswordExpiresAt: expiresAt }),
        },
      }),
    )
    console.log(`${isSuperAdmin ? 'SUPER ADMIN' : role} created: ${user.email} (${user.id})`)
    if (!chosen) {
      console.log(`Temporary password (shown once): ${password}`)
      console.log(`Log in before ${expiresAt.toISOString()} and set a new password.`)
    }
  }
} finally {
  await prisma.$disconnect()
}
