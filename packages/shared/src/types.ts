import type { PermissionKey } from './permissions'
// API contract types shared by apps/api and apps/web (Agentic_AI_Docs/api-contract.md, db-summary.md).
// Replace or extend with types generated from the OpenAPI spec once the API exists (D-013).
// Money = DECIMAL string ("1500.00"), dates = UTC ISO strings, ids = UUIDv7 strings.

export type Id = string
export type Money = string
export type IsoDate = string

// ---- Enums (exact DB values) ----
export type UserRole = 'STUDENT' | 'TEACHER' | 'PLATFORM_ADMIN'
export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED'
export type Locale = 'en' | 'bn'
export type MarketingChannel =
  | 'DIRECT'
  | 'ORGANIC_SEARCH'
  | 'FACEBOOK'
  | 'INSTAGRAM'
  | 'YOUTUBE'
  | 'TIKTOK'
  | 'LINKEDIN'
  | 'GOOGLE_ADS'
  | 'EMAIL'
  | 'REFERRAL'
  | 'OTHER'
export type CourseStatus = 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED'
export type NodeStatus = CourseStatus
export type NodeType = 'CHAPTER' | 'SECTION' | 'SUBSECTION' | 'LESSON' | 'QUIZ'
export type RevisionStatus = 'DRAFT' | 'PUBLISHED' | 'SUPERSEDED'
export type ContentKind = 'TEXT' | 'PDF' | 'VIDEO' | 'IMAGE' | 'FILE'
export type MediaKind = 'VIDEO' | 'PDF' | 'IMAGE' | 'FILE'
export type MediaStatus = 'PENDING_UPLOAD' | 'PROCESSING' | 'READY' | 'FAILED' | 'DELETED'
export type QuestionType = 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TRUE_FALSE'
export type AttemptStatus = 'IN_PROGRESS' | 'SUBMITTED' | 'ABANDONED'
export type EnrollmentStatus = 'ACTIVE' | 'REVOKED'
export type EnrollmentSource = 'PURCHASE' | 'MANUAL_GRANT' | 'FREE'
export type ProgressStatus = 'IN_PROGRESS' | 'COMPLETED'
export type DiscountType = 'PERCENT' | 'FIXED'
export type OrderStatus =
  'PENDING' | 'PAID' | 'CANCELLED' | 'EXPIRED' | 'PARTIALLY_REFUNDED' | 'REFUNDED'
export type PaymentStatus =
  | 'INITIATED'
  | 'PENDING'
  | 'VALIDATED'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'ON_HOLD'
  | 'DUPLICATE'
  | 'REJECTED'
export type RefundStatus = 'REQUESTED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
export type RefundMethod = 'GATEWAY' | 'MANUAL'
export type PayoutMethod = 'BANK_TRANSFER' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CASH' | 'OTHER'
/** Course-level role of the signed-in user (course_teachers + courses.course_admin_id). */
export type CourseRole = 'TEACHER' | 'COURSE_ADMIN'

// ---- Shared shapes ----
/** Tiptap JSON document; rendered by the app, never stored as HTML (Arch §6). */
export interface RichText {
  type: 'doc'
  content?: unknown[]
}

export interface Page<T> {
  items: T[]
  page: number
  pageSize: number
  total: number
}

// ---- Auth / users ----
export interface AuthUser {
  id: Id
  email: string
  fullName: string
  role: UserRole
  status: UserStatus
  preferredLocale: Locale
  emailVerifiedAt: IsoDate | null
  mustChangePassword: boolean
  tempPasswordExpiresAt: IsoDate | null
  avatarUrl: string | null
  bio: string | null
  /** Teacher one-liner on the teachers directory (Brief Q2). */
  headline: string | null
  courseRoles: { courseId: Id; role: CourseRole }[]
  /** Top admin tier (W3-32…35). */
  isSuperAdmin: boolean
  /** Menu permissions (packages/shared permissions.ts); every key for the Super Admin, none for students. */
  permissions: PermissionKey[]
}

export interface AuthTokens {
  accessToken: string
  user: AuthUser
}

export interface TeacherSummary {
  id: Id
  fullName: string
  avatarUrl: string | null
  /** Brief Q2 (users.headline). */
  headline: string | null
}

export interface TeacherProfile extends TeacherSummary {
  bio: string | null
  publishedCourseCount: number
}

// ---- Catalog ----
export interface CourseCounts {
  chapters: number
  lessons: number
  videos: number
  pdfs: number
  images: number
  files: number
  quizzes: number
}

export interface CourseSummary {
  id: Id
  slug: string
  title: string
  subtitle: string | null
  language: Locale
  price: Money
  currency: 'BDT'
  status: CourseStatus
  thumbnailUrl: string | null
  /** Lower-case, without '#'. */
  hashtags: string[]
  teachers: TeacherSummary[]
  counts: CourseCounts
  studentCount: number
  publishedAt: IsoDate | null
}

/** Average of visible reviews (course_reviews, Brief Q3). */
export interface RatingSummary {
  average: number
  count: number
}

export interface CourseDetail extends CourseSummary {
  overview: RichText | null
  courseAdminId: Id
  /** null while the course has no visible reviews. */
  rating: RatingSummary | null
}

/** Public outline item (V-03): titles only, no lesson bodies. */
export interface OutlineNode {
  id: Id
  parentId: Id | null
  nodeType: NodeType
  depth: number
  sortKey: string
  title: string
  isFreePreview: boolean
  contentKind: ContentKind | null
  durationSeconds: number | null
  children: OutlineNode[]
}

export interface CourseQuery {
  q?: string
  language?: Locale
  price?: 'free' | 'paid'
  teacherId?: Id
  /** One hashtag, without '#'. */
  tag?: string
  sort?: 'newest' | 'price_asc'
  page?: number
  pageSize?: number
}

// ---- Learning ----
export interface MyEnrollment {
  courseId: Id
  status: EnrollmentStatus
  source: EnrollmentSource
  progressPercent: number
  lessonsDone: number
  lessonsTotal: number
  lastNodeId: Id | null
  lastAccessedAt: IsoDate | null
  completedAt: IsoDate | null
}
