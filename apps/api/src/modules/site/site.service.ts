import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Prisma, withAudit } from '@shikhi/db';
import type { Job } from 'bullmq';
import { ENV, type Env } from '../../config/env';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { JobRegistry } from '../../jobs/job-registry';
import { enqueue } from '../notifications/outbox';
import { checkHomePage, homeCourseIds } from './home-page';
import { checkContent, imageRule, isSitePage, SITE_PAGES, type SitePageId } from './site-content';

const HISTORY = 20;
type Row = Prisma.SitePageGetPayload<object>;

/** W3-28…30: admins edit the text and images of /about and /contact; the web shows the live version. */
@Injectable()
export class SiteService implements OnModuleInit {
  private readonly log = new Logger(SiteService.name);
  private readonly imageOk: (url: string) => boolean;
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: JobRegistry,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.imageOk = imageRule(env.API_PUBLIC_URL);
  }

  onModuleInit() {
    this.registry.handle('maintenance', 'SITE_PAGE_PUBLISHED', (j: Job<{ aggregateId: string }>) => this.revalidate(j.data.aggregateId));
  }

  page(p: string): SitePageId {
    if (!isSitePage(p)) throw new AppError('NOT_FOUND');
    return p;
  }

  // ---- public ----
  async live(page: SitePageId) {
    const r = await this.prisma.db.sitePage.findUnique({ where: { page } });
    if (!r?.version) throw new AppError('NOT_FOUND'); // never published: the web shows its built-in text
    const live = { page, version: r.version, content: r.content, publishedAt: r.publishedAt };
    if (page === 'home') return { ...live, courses: await this.carouselCourses(r.content, true) };
    return page === 'homepage' ? { ...live, reviews: await this.homeReviews(r.content) } : live;
  }

  /** Reviews hand-picked for the home page, by id; hidden ones and those of unpublished courses drop out. */
  async homeReviews(content: unknown) {
    const s = (content as { sections?: { type: string; mode?: string; ids?: string[] }[] } | null)?.sections?.find((x) => x.type === 'reviews');
    if (s?.mode !== 'manual' || !s.ids?.length) return {};
    const rows = await this.prisma.db.courseReview.findMany({
      where: { id: { in: s.ids }, status: 'VISIBLE', course: { status: 'PUBLISHED', deletedAt: null } },
      include: { user: { select: { fullName: true } }, course: { select: { id: true, slug: true, title: true } } },
    });
    return Object.fromEntries(rows.map((r) => [r.id, { id: r.id, rating: r.rating, body: r.body, author: { fullName: r.user.fullName }, course: r.course }]));
  }

  /**
   * Courses the carousel slides point at, by id: slug, title, thumbnail. `publishedOnly` (public page) leaves
   * out the rest, so a slide whose course is unpublished or deleted simply does not show.
   */
  async carouselCourses(content: unknown, publishedOnly: boolean) {
    const slides = (content as { slides?: { courseId?: string; link?: { courseId?: string } }[] } | null)?.slides ?? [];
    const ids = [...new Set(slides.flatMap((s) => [s.courseId, s.link?.courseId]).filter((x): x is string => !!x))];
    if (!ids.length) return {};
    const rows = await this.prisma.db.course.findMany({
      where: { id: { in: ids }, deletedAt: null, ...(publishedOnly && { status: 'PUBLISHED' as const }) },
      select: { id: true, slug: true, title: true, status: true, thumbnailMediaId: true },
    });
    return Object.fromEntries(rows.map((c) => [c.id, { slug: c.slug, title: c.title, status: c.status, thumbnailUrl: c.thumbnailMediaId ? this.imageUrl(c.thumbnailMediaId) : null }]));
  }

  // ---- admin ----
  async list() {
    const rows = await this.prisma.db.sitePage.findMany();
    const names = await this.names(rows.map((r) => r.publishedById));
    return SITE_PAGES.map((page) => {
      const r = rows.find((x) => x.page === page);
      return { page, version: r?.version ?? 0, publishedAt: r?.publishedAt ?? null, publishedBy: this.by(names, r?.publishedById), hasDraft: !!r?.draft };
    });
  }

  /** 404 until someone saved or published the page (the editor then starts from the built-in text). */
  async get(page: SitePageId) {
    const r = await this.prisma.db.sitePage.findUnique({ where: { page } });
    if (!r) throw new AppError('NOT_FOUND');
    return this.adminView(r);
  }

  async saveDraft(ctx: RequestCtx, page: SitePageId, raw: unknown) {
    const draft = await this.check(page, raw, false);
    const data = { draft, draftSavedAt: new Date(), draftById: ctx.userId };
    await withAudit(this.prisma.db, ctx, (tx) => tx.sitePage.upsert({ where: { page }, create: { page, ...data }, update: data }), { action: 'SITE_PAGE_DRAFT_SAVED' });
    return this.get(page);
  }

  async discardDraft(ctx: RequestCtx, page: SitePageId) {
    const r = await this.prisma.db.sitePage.findUnique({ where: { page }, select: { draft: true } });
    if (!r?.draft) return;
    await withAudit(this.prisma.db, ctx, (tx) => tx.sitePage.update({ where: { page }, data: { draft: Prisma.DbNull, draftSavedAt: null, draftById: null } }), { action: 'SITE_PAGE_DRAFT_DISCARDED' });
  }

  /** Optimistic lock on the live version: a stale `baseVersion` (someone published meanwhile) is STALE_WRITE (409). */
  async publish(ctx: RequestCtx, page: SitePageId, d: { content: unknown; note?: string; baseVersion: number }) {
    const content = await this.check(page, d.content, true);
    const note = d.note?.trim() || null;
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.sitePage.createMany({ data: [{ page }], skipDuplicates: true });
        const version = d.baseVersion + 1;
        const n = await tx.sitePage.updateMany({
          where: { page, version: d.baseVersion },
          data: { version, content, publishedAt: new Date(), publishedById: ctx.userId, draft: Prisma.DbNull, draftSavedAt: null, draftById: null },
        });
        if (!n.count) throw new AppError('STALE_WRITE');
        await tx.sitePageVersion.create({ data: { page, version, content, note, publishedById: ctx.userId! } });
        // The web drops its cached copy (job below); written in this transaction so it is never lost.
        await enqueue(tx, { eventType: 'SITE_PAGE_PUBLISHED', aggregateType: 'site_page', aggregateId: page });
      },
      { action: 'SITE_PAGE_PUBLISHED', reason: note ?? undefined },
    );
    return this.get(page);
  }

  async revalidate(page: string) {
    if (!this.env.WEB_REVALIDATE_URL || !this.env.WEB_REVALIDATE_SECRET) return 'no-web-hook';
    const res = await fetch(this.env.WEB_REVALIDATE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-revalidate-secret': this.env.WEB_REVALIDATE_SECRET },
      body: JSON.stringify({ tags: [`site:${page}`] }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`web revalidate ${res.status}`); // retried by the queue
    this.log.log(`site:${page} revalidated`);
    return 'revalidated';
  }

  /** Stable public link of an uploaded image (D-043 redirect to a short signed URL). */
  imageUrl(mediaId: string) {
    return `${this.env.API_PUBLIC_URL}/api/v1/media/${mediaId}/public`;
  }

  private async check(page: SitePageId, raw: unknown, publish: boolean) {
    let known: Set<string> | null = null;
    if (page === 'home') known = new Set(Object.keys(await this.carouselCourses(raw, false)));
    if (page === 'homepage') {
      const ids = homeCourseIds(raw);
      const rows = ids.length ? await this.prisma.db.course.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } }) : [];
      known = new Set(rows.map((c) => c.id));
    }
    const opts = { publish, imageOk: this.imageOk, courseOk: (id: string) => !!known?.has(id) };
    const { content, errors } = page === 'homepage' ? checkHomePage(raw, opts) : checkContent(page, raw, opts);
    if (Object.keys(errors).length) throw new AppError('VALIDATION_FAILED', { fields: errors });
    return content as Prisma.InputJsonObject;
  }

  private async adminView(r: Row) {
    const history = await this.prisma.db.sitePageVersion.findMany({ where: { page: r.page }, orderBy: { version: 'desc' }, take: HISTORY });
    const names = await this.names([r.publishedById, ...history.map((h) => h.publishedById)]);
    return {
      page: r.page,
      version: r.version,
      publishedAt: r.publishedAt,
      publishedBy: this.by(names, r.publishedById),
      content: r.content, // null while version = 0
      draft: r.draft,
      draftSavedAt: r.draftSavedAt,
      history: history.map((h) => ({ version: h.version, note: h.note, publishedAt: h.publishedAt, publishedBy: this.by(names, h.publishedById) ?? { fullName: '—' }, content: h.content })),
    };
  }

  private async names(ids: (string | null)[]) {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    if (!want.length) return new Map<string, string>();
    const users = await this.prisma.db.user.findMany({ where: { id: { in: want } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private by(names: Map<string, string>, id: string | null | undefined) {
    return id ? { fullName: names.get(id) ?? '—' } : null;
  }
}
