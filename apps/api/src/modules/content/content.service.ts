import { Injectable } from '@nestjs/common';
import { withAudit, type Prisma } from '@shikhi/db';
import { CourseAccessService } from '../../common/auth/course-access.service';
import { AppError, toErrorResponse } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { CoursesService } from '../courses/courses.service';
import { QuizzesService } from '../quizzes/quizzes.service';
import type { CreateNodeDto, DraftDto, UpdateNodeDto } from './content.dto';

type NodeRow = Prisma.ContentNodeGetPayload<object>;

export interface StudioNode {
  id: string;
  parentId: string | null;
  nodeType: NodeRow['nodeType'];
  depth: number;
  sortKey: string;
  title: string;
  status: NodeRow['status'];
  isFreePreview: boolean;
  lockVersion: number;
  hasDraft: boolean;
  hasLive: boolean;
  quizId: string | null;
  children: StudioNode[];
}

/** Binary order, same as the ascii_bin column (fractional-indexing keys). */
export const bySortKey = (a: { sortKey: string }, b: { sortKey: string }) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0);

export function nest<T extends { id: string; parentId: string | null; sortKey: string; children: T[] }>(flat: T[]): T[] {
  const byId = new Map(flat.map((n) => [n.id, n]));
  const roots: T[] = [];
  for (const n of [...flat].sort(bySortKey)) (n.parentId && byId.get(n.parentId) ? byId.get(n.parentId)!.children : roots).push(n);
  return roots;
}

/** T-03, T-04, T-06, T-07, T-08 (content_nodes, content_revisions, attachments). */
@Injectable()
export class ContentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courses: CoursesService,
    private readonly quizzes: QuizzesService,
    private readonly access: CourseAccessService,
  ) {}

  async tree(courseId: string): Promise<StudioNode[]> {
    const rows = await this.prisma.db.contentNode.findMany({
      where: { courseId, deletedAt: null },
      include: { revisions: { where: { status: { in: ['DRAFT', 'PUBLISHED'] } }, select: { status: true } }, quiz: { select: { id: true } } },
    });
    return nest(rows.map((n) => this.studioNode(n, n.revisions.map((r) => r.status), n.quiz?.id ?? null)));
  }

  async create(ctx: RequestCtx, d: CreateNodeDto) {
    await this.courses.require(d.courseId);
    const node = await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        // DB: INVALID_TREE, PARENT_NOT_FOUND, PARENT_DELETED, NODE_COURSE_MISMATCH; duplicate sortKey among live siblings → DUPLICATE.
        const n = await tx.contentNode.create({ data: { courseId: d.courseId, parentId: d.parentId ?? null, nodeType: d.nodeType, title: d.title, sortKey: d.sortKey, createdById: ctx.userId! } });
        if (d.nodeType === 'QUIZ') await this.quizzes.createFor(tx, n.id, d.courseId); // T-05
        return n;
      },
      { action: 'NODE_CREATED' },
    ).catch(sortKeyClash);
    return this.node(node.id);
  }

  async update(ctx: RequestCtx, id: string, d: UpdateNodeDto) {
    const n = await this.requireNode(id);
    if (d.title !== undefined && n.nodeType === 'LESSON') throw new AppError('VALIDATION_FAILED', { fields: { title: 'NOT_ALLOWED' } });
    if (d.isFreePreview !== undefined && n.nodeType !== 'LESSON') throw new AppError('VALIDATION_FAILED', { fields: { isFreePreview: 'NOT_ALLOWED' } });
    const { lockVersion, ...data } = d;
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const r = await tx.contentNode.updateMany({ where: { id, lockVersion }, data: { ...data, updatedById: ctx.userId, lockVersion: { increment: 1 } } });
        if (r.count === 0) throw new AppError('STALE_WRITE');
        if (n.status === 'PUBLISHED') await this.courses.changed(tx, n.courseId);
      },
      { action: d.parentId !== undefined || d.sortKey !== undefined ? 'NODE_MOVED' : 'NODE_UPDATED' },
    ).catch(sortKeyClash);
    await this.courses.dropOutline(n.courseId);
    return this.node(id);
  }

  async revisions(id: string) {
    const n = await this.requireNode(id);
    if (n.nodeType !== 'LESSON') throw new AppError('REVISION_NODE_NOT_LESSON');
    const revs = await this.prisma.db.contentRevision.findMany({
      where: { nodeId: id, status: { in: ['DRAFT', 'PUBLISHED'] } },
      include: { attachments: { orderBy: { sortOrder: 'asc' }, select: { mediaAssetId: true, label: true, sortOrder: true } } },
    });
    const view = (r?: (typeof revs)[number]) =>
      r && { id: r.id, revisionNo: r.revisionNo, status: r.status, title: r.title, contentKind: r.contentKind, body: r.body, mediaAssetId: r.mediaAssetId, estimatedMinutes: r.estimatedMinutes, lockVersion: r.lockVersion, publishedAt: r.publishedAt, updatedAt: r.updatedAt, attachments: r.attachments };
    return { draft: view(revs.find((r) => r.status === 'DRAFT')) ?? null, live: view(revs.find((r) => r.status === 'PUBLISHED')) ?? null };
  }

  /** Autosave target: the lesson's single draft (created on first save). */
  async saveDraft(ctx: RequestCtx, id: string, d: DraftDto) {
    const n = await this.requireNode(id);
    if (n.nodeType !== 'LESSON') throw new AppError('REVISION_NODE_NOT_LESSON');
    if (d.contentKind !== 'TEXT' && !d.mediaAssetId) throw new AppError('VALIDATION_FAILED', { fields: { mediaAssetId: 'REQUIRED' } });
    const fields = {
      title: d.title,
      contentKind: d.contentKind,
      body: d.body === undefined ? undefined : ((d.body ?? undefined) as Prisma.InputJsonValue | undefined),
      mediaAssetId: d.contentKind === 'TEXT' ? null : d.mediaAssetId,
      estimatedMinutes: d.estimatedMinutes,
      updatedById: ctx.userId,
    };
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const draft = await tx.contentRevision.findFirst({ where: { nodeId: id, status: 'DRAFT' } });
        let revisionId: string;
        if (draft) {
          if (d.lockVersion === undefined) throw new AppError('VALIDATION_FAILED', { fields: { lockVersion: 'REQUIRED' } });
          const r = await tx.contentRevision.updateMany({ where: { id: draft.id, lockVersion: d.lockVersion }, data: { ...fields, lockVersion: { increment: 1 } } });
          if (r.count === 0) throw new AppError('STALE_WRITE');
          revisionId = draft.id;
        } else {
          // DB: MEDIA_KIND_MISMATCH, MEDIA_FROM_OTHER_COURSE, NODE_DELETED
          revisionId = (await tx.contentRevision.create({ data: { ...fields, nodeId: id, courseId: n.courseId, createdById: ctx.userId! } })).id;
        }
        if (d.attachments) {
          await tx.contentRevisionAttachment.deleteMany({ where: { revisionId } });
          if (d.attachments.length)
            await tx.contentRevisionAttachment.createMany({ data: d.attachments.map((a, i) => ({ revisionId, mediaAssetId: a.mediaAssetId, label: a.label, sortOrder: i })) });
        }
      },
      { action: 'DRAFT_SAVED' },
    );
    return (await this.revisions(id)).draft;
  }

  async publish(ctx: RequestCtx, id: string) {
    const n = await this.requireNode(id);
    if (n.nodeType === 'QUIZ') await this.quizzes.assertPublishable(id); // friendly details; the DB re-checks
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const hasDraft = n.nodeType === 'LESSON' && (await tx.contentRevision.count({ where: { nodeId: id, status: 'DRAFT' } })) > 0;
        // Lessons go live through the procedure (draft → live, old live → history); an unpublished lesson without a new
        // draft is re-shown as it was (DB: LESSON_NOT_PUBLISHABLE when it never had a live revision).
        if (hasDraft) await tx.$executeRaw`CALL sp_publish_lesson(${id}, ${ctx.userId})`;
        else if (n.status !== 'PUBLISHED' || n.nodeType === 'LESSON')
          await tx.contentNode.update({ where: { id }, data: { status: 'PUBLISHED', updatedById: ctx.userId, lockVersion: { increment: 1 } } });
        await this.courses.changed(tx, n.courseId);
      },
      { action: n.nodeType === 'LESSON' ? 'LESSON_PUBLISHED' : 'NODE_PUBLISHED' },
    );
    await this.courses.dropOutline(n.courseId);
    return this.node(id);
  }

  /**
   * Publishes every pending node among `nodeIds`, plus the parents students need to reach them.
   * Deepest first, so a parent opens only once its content is live, and never for a child that failed.
   * shortcut: one transaction and one COURSE_CHANGED per node; move to a job if courses reach thousands of nodes.
   */
  async publishMany(ctx: RequestCtx, courseId: string, nodeIds: string[]) {
    const nodes = await this.prisma.db.contentNode.findMany({
      where: { courseId, deletedAt: null },
      select: { id: true, parentId: true, status: true, revisions: { where: { status: 'DRAFT' }, select: { id: true } } },
      orderBy: { depth: 'desc' },
    });
    const wanted = new Set(nodeIds);
    const skipped: { id: string; code: string }[] = [];
    let published = 0;
    for (const n of nodes) {
      if (!wanted.has(n.id)) continue;
      if (n.status !== 'PUBLISHED' || n.revisions.length) {
        try {
          await this.publish(ctx, n.id);
          published++;
        } catch (e) {
          const { body, unexpected } = toErrorResponse(e);
          if (unexpected) throw e;
          skipped.push({ id: n.id, code: body.code });
          continue;
        }
      }
      if (n.parentId) wanted.add(n.parentId);
    }
    return { published, skipped };
  }

  async unpublish(ctx: RequestCtx, id: string) {
    const n = await this.requireNode(id);
    if (n.status !== 'PUBLISHED') return this.node(id);
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.contentNode.update({ where: { id }, data: { status: 'UNPUBLISHED', updatedById: ctx.userId, lockVersion: { increment: 1 } } });
        await this.courses.changed(tx, n.courseId);
      },
      { action: 'NODE_UNPUBLISHED' },
    );
    await this.courses.dropOutline(n.courseId);
    return this.node(id);
  }

  /** T-07: the whole live subtree in one batch (sp_soft_delete_node); a platform admin restores it. */
  async softDelete(ctx: RequestCtx, id: string) {
    const n = await this.requireNode(id, true);
    const result = await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.$executeRaw`CALL sp_soft_delete_node(${id}, ${ctx.userId})`; // DB: NODE_ALREADY_DELETED
        const after = await tx.contentNode.findUniqueOrThrow({ where: { id }, select: { deleteBatchId: true } });
        const count = await tx.contentNode.count({ where: { deleteBatchId: after.deleteBatchId } });
        await this.courses.changed(tx, n.courseId);
        return { deleteBatchId: after.deleteBatchId, count };
      },
      { action: 'NODE_DELETED' },
    );
    await this.courses.dropOutline(n.courseId);
    return result;
  }

  /** W2-13: delete batches of a course (root of each batch + how many nodes it holds). */
  async deleted(courseId: string) {
    const rows = await this.prisma.db.contentNode.findMany({
      where: { courseId, deletedAt: { not: null } },
      select: { id: true, parentId: true, nodeType: true, title: true, deletedAt: true, deletedById: true, deleteBatchId: true },
      orderBy: { deletedAt: 'desc' },
    });
    const batchOf = new Map(rows.map((r) => [r.id, r.deleteBatchId]));
    const roots = rows.filter((r) => !r.parentId || batchOf.get(r.parentId) !== r.deleteBatchId);
    const [requests, deleters] = await Promise.all([
      this.prisma.db.nodeRestoreRequest.findMany({ where: { nodeId: { in: roots.map((r) => r.id) } }, orderBy: { createdAt: 'desc' }, include: { requestedBy: { select: { fullName: true } } } }),
      this.prisma.db.user.findMany({ where: { id: { in: roots.map((r) => r.deletedById).filter((x): x is string => !!x) } }, select: { id: true, fullName: true } }),
    ]);
    const nameOf = new Map(deleters.map((u) => [u.id, u.fullName]));
    return roots.map((r) => {
      const req = requests.find((x) => x.nodeId === r.id);
      return {
        ...r,
        deletedByName: r.deletedById ? (nameOf.get(r.deletedById) ?? null) : null,
        count: rows.filter((x) => x.deleteBatchId === r.deleteBatchId).length,
        restoreRequest: req
          ? { id: req.id, status: req.status, reason: req.reason, requestedBy: req.requestedBy.fullName, createdAt: req.createdAt, resolutionNote: req.resolutionNote, resolvedAt: req.resolvedAt }
          : null,
      };
    });
  }

  /** Brief Q13: a course teacher asks the platform admin to restore a deleted batch (one open request per batch). */
  async requestRestore(ctx: RequestCtx, id: string, reason?: string) {
    const n = await this.requireNode(id, true);
    if (!n.deletedAt) throw new AppError('NODE_NOT_DELETED');
    const parent = n.parentId ? await this.prisma.db.contentNode.findUnique({ where: { id: n.parentId }, select: { deleteBatchId: true } }) : null;
    if (parent && parent.deleteBatchId === n.deleteBatchId) throw new AppError('NOT_BATCH_ROOT');
    if (await this.prisma.db.nodeRestoreRequest.count({ where: { nodeId: id, status: 'REQUESTED' } })) throw new AppError('DUPLICATE');
    return withAudit(
      this.prisma.db,
      ctx,
      (tx) => tx.nodeRestoreRequest.create({ data: { nodeId: id, courseId: n.courseId, requestedById: ctx.userId!, reason: reason?.trim() || null } }),
      { action: 'RESTORE_REQUESTED' },
    );
  }

  /** The admin turns a request down (the batch stays deleted). */
  async declineRestore(ctx: RequestCtx, requestId: string, note: string) {
    const r = await this.prisma.db.nodeRestoreRequest.findUnique({ where: { id: requestId } });
    if (!r) throw new AppError('NOT_FOUND');
    if (r.status !== 'REQUESTED') throw new AppError('DUPLICATE');
    return withAudit(
      this.prisma.db,
      ctx,
      (tx) => tx.nodeRestoreRequest.update({ where: { id: requestId }, data: { status: 'DECLINED', resolvedById: ctx.userId, resolvedAt: new Date(), resolutionNote: note } }),
      { action: 'RESTORE_DECLINED', reason: note },
    );
  }

  /** A-03 / T-07 restore (admin route): the exact batch via sp_restore_node. */
  async restore(ctx: RequestCtx, id: string, reason: string) {
    const n = await this.prisma.db.contentNode.findUnique({ where: { id } });
    if (!n) throw new AppError('NOT_FOUND');
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.$executeRaw`CALL sp_restore_node(${id}, ${ctx.userId})`; // DB: NODE_NOT_DELETED, NOT_BATCH_ROOT, PARENT_DELETED; SORT_KEY_CONFLICT → move the live sibling first (deleted nodes are frozen)
        await tx.nodeRestoreRequest.updateMany({ where: { nodeId: id, status: 'REQUESTED' }, data: { status: 'RESTORED', resolvedById: ctx.userId, resolvedAt: new Date(), resolutionNote: reason } });
        await this.courses.changed(tx, n.courseId);
      },
      { action: 'NODE_RESTORED', reason },
    );
    await this.courses.dropOutline(n.courseId);
    return this.node(id);
  }

  // ---- learner side (S-03, S-04, V-04) ----
  /** One lesson or quiz as a student sees it: live revision only, access decided by fn_can_access_node. */
  async learnerView(ctx: RequestCtx, id: string, outlineOf: (courseId: string) => Promise<{ id: string; nodeType: string; children: unknown[] }[]>) {
    const reason = await this.access.canAccessNode(ctx.userId, id);
    if (reason !== 'OK') throw CourseAccessService.denyError(reason);
    const n = await this.prisma.db.contentNode.findUniqueOrThrow({
      where: { id },
      include: {
        revisions: { where: { status: 'PUBLISHED' }, include: { attachments: { orderBy: { sortOrder: 'asc' }, include: { mediaAsset: { select: { kind: true, originalFilename: true, mimeType: true, sizeBytes: true } } } } } },
        quiz: { select: { id: true } },
      },
    });
    if (n.nodeType !== 'LESSON' && n.nodeType !== 'QUIZ') throw new AppError('NOT_FOUND');
    const r = n.revisions[0];
    // prev / next in reading order over the visible outline (lessons and quizzes only).
    const flat: string[] = [];
    const walk = (nodes: { id: string; nodeType: string; children: unknown[] }[]) => {
      for (const x of nodes) {
        if (x.nodeType === 'LESSON' || x.nodeType === 'QUIZ') flat.push(x.id);
        walk(x.children as typeof nodes);
      }
    };
    walk(await outlineOf(n.courseId));
    const i = flat.indexOf(id);
    return {
      node: { id: n.id, courseId: n.courseId, parentId: n.parentId, nodeType: n.nodeType, title: n.title, isFreePreview: n.isFreePreview, quizId: n.quiz?.id ?? null },
      revision: r
        ? {
            contentKind: r.contentKind, title: r.title, body: r.body, mediaAssetId: r.mediaAssetId, estimatedMinutes: r.estimatedMinutes, publishedAt: r.publishedAt,
            attachments: r.attachments.map((a) => ({ mediaAssetId: a.mediaAssetId, label: a.label, kind: a.mediaAsset.kind, filename: a.mediaAsset.originalFilename, mimeType: a.mediaAsset.mimeType, sizeBytes: a.mediaAsset.sizeBytes == null ? null : Number(a.mediaAsset.sizeBytes) })),
          }
        : null,
      prevId: i > 0 ? flat[i - 1] : null,
      nextId: i >= 0 && i < flat.length - 1 ? flat[i + 1] : null,
    };
  }

  // ---- helpers ----
  private async node(id: string) {
    const n = await this.prisma.db.contentNode.findUniqueOrThrow({
      where: { id },
      include: { revisions: { where: { status: { in: ['DRAFT', 'PUBLISHED'] } }, select: { status: true } }, quiz: { select: { id: true } } },
    });
    return this.studioNode(n, n.revisions.map((r) => r.status), n.quiz?.id ?? null);
  }

  private studioNode(n: NodeRow, revStatuses: string[], quizId: string | null): StudioNode {
    return {
      id: n.id, parentId: n.parentId, nodeType: n.nodeType, depth: n.depth, sortKey: n.sortKey, title: n.title, status: n.status,
      isFreePreview: n.isFreePreview, lockVersion: n.lockVersion, hasDraft: revStatuses.includes('DRAFT'), hasLive: revStatuses.includes('PUBLISHED'), quizId, children: [],
    };
  }

  private async requireNode(id: string, allowDeleted = false) {
    const n = await this.prisma.db.contentNode.findUnique({ where: { id } });
    if (!n) throw new AppError('NOT_FOUND');
    if (n.deletedAt && !allowDeleted) throw new AppError('NODE_DELETED');
    return n;
  }
}

/** Two live siblings can't share a sortKey (unique index) → the SORT_KEY_CONFLICT code the web knows. */
function sortKeyClash(e: unknown): never {
  if ((e as { code?: string }).code === 'P2002') throw new AppError('SORT_KEY_CONFLICT');
  throw e;
}

