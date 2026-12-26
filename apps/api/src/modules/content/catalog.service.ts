import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withAudit } from '@shikhi/db';
import type { CourseCounts, CourseDetail, CourseSummary, OutlineNode, Page, TeacherProfile, TeacherSummary } from '@shikhi/shared';
import { CourseAccessService } from '../../common/auth/course-access.service';
import { AppError } from '../../common/errors';
import { pageOf, skipTake } from '../../common/pagination';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis';
import { outlineKey } from '../courses/course-cache';
import { money, tagsOf } from '../courses/courses.service';
import type { CourseQueryDto, TeacherQueryDto } from './catalog.dto';
import { nest } from './content.service';

const OUTLINE_TTL_SECONDS = 600; // Arch §8: public outline in Redis for 10 min

type CourseWithTeachers = Prisma.CourseGetPayload<{ include: { teachers: { include: { user: true } } } }>;

/**
 * Public read side (V-01…V-03, #12). shortcut: reads courses / course_teachers / users directly as a read model
 * instead of through each owning service; split per module if these queries grow.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly access: CourseAccessService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Stable public URL for an image; it redirects to a fresh 5-minute signed URL (cache-safe for ISR pages). */
  publicImageUrl(mediaId: string | null) {
    return mediaId ? `${this.env.API_PUBLIC_URL}/api/v1/media/${mediaId}/public` : null;
  }

  async list(q: CourseQueryDto, ctx?: RequestCtx, logSearch = false): Promise<Page<CourseSummary>> {
    const term = q.q?.trim();
    // '#phys' searches hashtags only (prefix); a plain word also matches a hashtag exactly (W1-03).
    const tagPrefix = term?.startsWith('#') ? term.slice(1).toLowerCase() : null;
    const tagIds = tagPrefix !== null ? await this.idsWithTagPrefix(tagPrefix) : null;
    const where: Prisma.CourseWhereInput = {
      status: 'PUBLISHED',
      deletedAt: null,
      language: q.language,
      ...(q.price === 'free' && { price: 0 }),
      ...(q.price === 'paid' && { price: { gt: 0 } }),
      ...(q.teacherId && { teachers: { some: { userId: q.teacherId, status: 'ACTIVE' } } }),
      ...(q.tag && { hashtags: { array_contains: [q.tag] } }),
      ...(tagIds && { id: { in: tagIds } }),
      ...(term && !tagIds && { OR: [{ title: { contains: term } }, { subtitle: { contains: term } }, { hashtags: { array_contains: [term.toLowerCase()] } }] }),
    };
    const orderBy: Prisma.CourseOrderByWithRelationInput[] = q.sort === 'price_asc' ? [{ price: 'asc' }, { publishedAt: 'desc' }] : [{ publishedAt: 'desc' }];
    const [rows, total] = await Promise.all([
      this.prisma.db.course.findMany({ where, orderBy, ...skipTake(q), include: this.teacherInclude }),
      this.prisma.db.course.count({ where }),
    ]);
    if (logSearch && term && ctx) await this.logSearch(ctx, term, total);
    return pageOf(await this.summaries(rows), total, q);
  }

  /** Hashtags on published courses, most used first (catalog chips, studio suggestions). */
  async hashtags(limit = 20): Promise<{ tag: string; courses: number }[]> {
    // shortcut: counts in memory over every published course; move to a tag table if the catalog grows past a few thousand.
    const rows = await this.prisma.db.course.findMany({ where: { status: 'PUBLISHED', deletedAt: null, hashtags: { not: Prisma.AnyNull } }, select: { hashtags: true } });
    const n = new Map<string, number>();
    for (const r of rows) for (const t of tagsOf(r.hashtags)) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([tag, courses]) => ({ tag, courses }));
  }

  private async idsWithTagPrefix(prefix: string) {
    const like = `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
      SELECT id FROM courses WHERE status = 'PUBLISHED' AND deleted_at IS NULL AND JSON_SEARCH(hashtags, 'one', ${like}) IS NOT NULL`;
    return rows.map((r) => r.id);
  }

  /** V-02. Old slugs resolve (body carries the canonical slug). Unpublished: owners and enrolled students only. */
  async detail(slug: string, ctx: RequestCtx): Promise<CourseDetail> {
    const c = await this.findBySlug(slug);
    await this.assertCanSee(c, ctx);
    const [summary] = await this.summaries([c]);
    const r = await this.prisma.db.courseReview.aggregate({ where: { courseId: c.id, status: 'VISIBLE' }, _avg: { rating: true }, _count: true });
    const rating = r._count ? { average: Math.round((r._avg.rating ?? 0) * 10) / 10, count: r._count } : null;
    return { ...summary, overview: (c.overview as CourseDetail['overview']) ?? null, courseAdminId: c.courseAdminId, rating };
  }

  /** V-03: titles only, visible nodes only. Cached 10 min; busted by COURSE_CHANGED / COURSE_PUBLISHED. */
  async outline(slug: string, ctx: RequestCtx): Promise<OutlineNode[]> {
    const c = await this.findBySlug(slug);
    await this.assertCanSee(c, ctx);
    return this.outlineOf(c.id);
  }

  async outlineOf(courseId: string): Promise<OutlineNode[]> {
    const cached = await this.redis.client.get(outlineKey(courseId)).catch(() => null);
    if (cached) return JSON.parse(cached) as OutlineNode[];
    const rows = await this.prisma.db.$queryRaw<{ id: string; parentId: string | null; nodeType: OutlineNode['nodeType']; depth: number; sortKey: string; title: string; isFreePreview: number | boolean; contentKind: OutlineNode['contentKind']; durationSeconds: number | null }[]>`
      SELECT n.id, n.parent_id AS parentId, n.node_type AS nodeType, n.depth, n.sort_key AS sortKey, n.title,
             n.is_free_preview AS isFreePreview, r.content_kind AS contentKind, m.duration_seconds AS durationSeconds
        FROM content_nodes n
        JOIN v_node_visibility v ON v.id = n.id AND v.is_visible = 1
        LEFT JOIN content_revisions r ON r.node_id = n.id AND r.status = 'PUBLISHED'
        LEFT JOIN media_assets m ON m.id = r.media_asset_id
       WHERE n.course_id = ${courseId}`;
    const tree = nest(
      rows.map((r) => ({ ...r, depth: Number(r.depth), isFreePreview: Boolean(Number(r.isFreePreview)), durationSeconds: r.durationSeconds == null ? null : Number(r.durationSeconds), children: [] as OutlineNode[] })),
    );
    await this.redis.client.set(outlineKey(courseId), JSON.stringify(tree), 'EX', OUTLINE_TTL_SECONDS).catch(() => undefined);
    return tree;
  }

  async teachers(q: TeacherQueryDto): Promise<Page<TeacherProfile>> {
    const where: Prisma.UserWhereInput = {
      role: { in: ['TEACHER', 'PLATFORM_ADMIN'] },
      status: 'ACTIVE',
      teaching: { some: { status: 'ACTIVE', showOnCoursePage: true, course: { status: 'PUBLISHED', deletedAt: null } } },
      ...(q.q && { fullName: { contains: q.q.trim() } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.user.findMany({ where, orderBy: { fullName: 'asc' }, ...skipTake(q), include: this.publishedTeaching }),
      this.prisma.db.user.count({ where }),
    ]);
    return pageOf(rows.map((u) => this.profile(u)), total, q);
  }

  async teacher(id: string): Promise<TeacherProfile> {
    const u = await this.prisma.db.user.findFirst({ where: { id, status: 'ACTIVE', teaching: { some: { status: 'ACTIVE', showOnCoursePage: true, course: { status: 'PUBLISHED', deletedAt: null } } } }, include: this.publishedTeaching });
    if (!u) throw new AppError('NOT_FOUND');
    return this.profile(u);
  }

  /** Enrolled-student summaries for /me/courses. */
  async summariesOf(courseIds: string[]) {
    const rows = await this.prisma.db.course.findMany({ where: { id: { in: courseIds } }, include: this.teacherInclude });
    return new Map((await this.summaries(rows)).map((s) => [s.id, s]));
  }

  // ---- helpers ----
  private readonly teacherInclude = {
    teachers: { where: { status: 'ACTIVE' as const, showOnCoursePage: true }, orderBy: [{ displayOrder: 'asc' as const }, { addedAt: 'asc' as const }], include: { user: true } },
  };
  private readonly publishedTeaching = { teaching: { where: { status: 'ACTIVE' as const, showOnCoursePage: true, course: { status: 'PUBLISHED' as const, deletedAt: null } }, select: { id: true } } };

  private profile(u: { id: string; fullName: string; avatarMediaId: string | null; bio: string | null; headline: string | null; teaching: unknown[] }): TeacherProfile {
    return { id: u.id, fullName: u.fullName, avatarUrl: this.publicImageUrl(u.avatarMediaId), headline: u.headline, bio: u.bio, publishedCourseCount: u.teaching.length };
  }

  private async summaries(rows: CourseWithTeachers[]): Promise<CourseSummary[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [counts, students] = await Promise.all([this.counts(ids), this.prisma.db.enrollment.groupBy({ by: ['courseId'], where: { courseId: { in: ids }, status: 'ACTIVE' }, _count: true })]);
    const studentsBy = new Map(students.map((s) => [s.courseId, s._count]));
    return rows.map((c) => ({
      id: c.id, slug: c.slug, title: c.title, subtitle: c.subtitle, language: c.language, price: money(c.price)!, currency: 'BDT', status: c.status,
      thumbnailUrl: this.publicImageUrl(c.thumbnailMediaId),
      hashtags: tagsOf(c.hashtags),
      teachers: c.teachers.map((t): TeacherSummary => ({ id: t.user.id, fullName: t.user.fullName, avatarUrl: this.publicImageUrl(t.user.avatarMediaId), headline: t.user.headline })),
      counts: counts.get(c.id) ?? emptyCounts(),
      studentCount: studentsBy.get(c.id) ?? 0,
      publishedAt: c.publishedAt?.toISOString() ?? null,
    }));
  }

  /** "This course includes" counts over visible content (W1-04). */
  private async counts(courseIds: string[]) {
    const rows = await this.prisma.db.$queryRaw<{ courseId: string; nodeType: string; contentKind: string | null; n: bigint | number }[]>`
      SELECT v.course_id AS courseId, v.node_type AS nodeType, r.content_kind AS contentKind, COUNT(*) AS n
        FROM v_node_visibility v
        LEFT JOIN content_revisions r ON r.node_id = v.id AND r.status = 'PUBLISHED'
       WHERE v.is_visible = 1 AND v.course_id IN (${Prisma.join(courseIds)})
       GROUP BY v.course_id, v.node_type, r.content_kind`;
    const out = new Map<string, CourseCounts>();
    for (const r of rows) {
      const c = out.get(r.courseId) ?? emptyCounts();
      const n = Number(r.n);
      if (r.nodeType === 'CHAPTER') c.chapters += n;
      if (r.nodeType === 'QUIZ') c.quizzes += n;
      if (r.nodeType === 'LESSON') {
        c.lessons += n;
        if (r.contentKind === 'VIDEO') c.videos += n;
        if (r.contentKind === 'PDF') c.pdfs += n;
        if (r.contentKind === 'IMAGE') c.images += n;
        if (r.contentKind === 'FILE') c.files += n;
      }
      out.set(r.courseId, c);
    }
    return out;
  }

  private async findBySlug(slug: string) {
    const s = slug.trim().toLowerCase();
    const c =
      (await this.prisma.db.course.findFirst({ where: { slug: s, deletedAt: null }, include: this.teacherInclude })) ??
      (await this.prisma.db.courseSlugRedirect.findUnique({ where: { oldSlug: s }, select: { course: { include: this.teacherInclude } } }))?.course;
    if (!c || c.deletedAt) throw new AppError('NOT_FOUND');
    return c;
  }

  private async assertCanSee(c: { id: string; status: string }, ctx: RequestCtx) {
    if (c.status === 'PUBLISHED' || ctx.role === 'PLATFORM_ADMIN') return;
    if (ctx.userId && ((await this.access.roleOf(ctx.userId, c.id)) || (ctx.role === 'STUDENT' && (await this.prisma.db.enrollment.count({ where: { userId: ctx.userId, courseId: c.id, status: 'ACTIVE' } }))))) return;
    throw new AppError('NOT_FOUND');
  }

  private logSearch(ctx: RequestCtx, term: string, resultCount: number) {
    const query = term.slice(0, 255);
    return withAudit(this.prisma.db, ctx, (tx) =>
      tx.searchLog.create({ data: { query, normalizedQuery: query.toLowerCase().replace(/\s+/g, ' '), locale: ctx.locale, resultCount, userId: ctx.userId } }),
    );
  }
}

const emptyCounts = (): CourseCounts => ({ chapters: 0, lessons: 0, videos: 0, pdfs: 0, images: 0, files: 0, quizzes: 0 });
