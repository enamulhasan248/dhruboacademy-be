// Menu permissions (W3-32…35). One catalog for the API guard and the web: every menu and every independent
// action on it. A key is `<area>.<menu>.<action>`: `admin.*` for Admins, `studio.*` for Teachers.
// The Super Admin always has every key and is the only one who edits them. Admins get no studio keys (D-056).

export const PERMISSION_AREAS = {
  admin: {
    dashboard: ['view'],
    users: ['view', 'suspend', 'reactivate', 'deactivate', 'resetPassword'],
    teachers: ['create'],
    courses: ['view', 'setPrice', 'unpublish', 'changeAdmin'],
    deleted: ['view', 'restore', 'decline'],
    enrollments: ['view', 'grant', 'revoke'],
    reviews: ['view', 'hide', 'show'],
    contact: ['view', 'handle'],
    orders: ['view'],
    payments: ['view', 'release', 'refuse'],
    refunds: ['view', 'create', 'complete', 'cancel'],
    coupons: ['view', 'create', 'update'],
    shares: ['view', 'create'],
    payouts: ['view', 'record', 'cancel', 'adjust'],
    ledger: ['view'],
    analytics: ['view'],
    acquisition: ['view', 'adSpend'],
    coursePerf: ['view'],
    sales: ['view'],
    engagement: ['view'],
    sitePages: ['view', 'update', 'publish'],
    carousel: ['view', 'publish'],
    homePage: ['view', 'update', 'publish'],
    settings: ['view', 'update'],
    audit: ['view'],
    jobs: ['view', 'retry'],
    monitoring: ['view'],
  },
  studio: {
    courses: ['view', 'create', 'update', 'publish', 'unpublish', 'delete'],
    content: ['view', 'create', 'update', 'delete', 'publish', 'unpublish'],
    media: ['view', 'upload', 'delete'],
    quizzes: ['view', 'create', 'update', 'delete'],
    deleted: ['view', 'request'],
    team: ['view', 'add', 'remove'],
    pricing: ['view', 'setPrice', 'create', 'update'],
    history: ['view'],
    students: ['view'],
    earnings: ['view'],
  },
} as const

type Areas = typeof PERMISSION_AREAS
export type PermissionArea = keyof Areas
export type PermissionKey = {
  [A in PermissionArea]: {
    [M in keyof Areas[A]]: `${A}.${M & string}.${Areas[A][M] extends readonly (infer X)[] ? X & string : never}`
  }[keyof Areas[A]]
}[PermissionArea]

/** Studio menus that also need the course admin role on the course (both must allow). */
export const COURSE_ADMIN_MENUS = ['team', 'pricing', 'history'] as const

export const ALL_PERMISSIONS = {
  admin: Object.entries(PERMISSION_AREAS.admin).flatMap(([m, acts]) => acts.map((a) => `admin.${m}.${a}`)),
  studio: Object.entries(PERMISSION_AREAS.studio).flatMap(([m, acts]) => acts.map((a) => `studio.${m}.${a}`)),
} as Record<PermissionArea, PermissionKey[]>

const KNOWN = new Set<string>([...ALL_PERMISSIONS.admin, ...ALL_PERMISSIONS.studio])
export const isPermissionKey = (k: unknown): k is PermissionKey => typeof k === 'string' && KNOWN.has(k)

/** Template role → area. Admins get admin.* keys, teachers studio.* keys. */
export const TEMPLATE_ROLES = { ADMIN: 'admin', TEACHER: 'studio' } as const
export type TemplateRole = keyof typeof TEMPLATE_ROLES

/**
 * Normalises a key list for a role: known keys of that area only, de-duplicated, and every action brings
 * the menu's `view` (a menu without view has no actions). Order follows the catalog.
 */
export function normalizePermissions(role: TemplateRole, keys: readonly string[]): PermissionKey[] {
  const area = TEMPLATE_ROLES[role]
  const want = new Set(keys.filter((k) => k.startsWith(`${area}.`) && KNOWN.has(k)))
  for (const k of [...want]) want.add(`${k.split('.').slice(0, 2).join('.')}.view`)
  return ALL_PERMISSIONS[area].filter((k) => want.has(k) && KNOWN.has(k))
}
