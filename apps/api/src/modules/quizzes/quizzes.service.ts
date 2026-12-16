import { Injectable } from '@nestjs/common';
import { withAudit, type Prisma } from '@shikhi/db';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import type { QuestionDto, QuizSettingsDto } from './quizzes.dto';

type Tx = Prisma.TransactionClient;
type Q = { id: string; questionType: string; options: { isCorrect: boolean }[] };

/** Same rules as sp_check_node_publishable, so the builder can show which question is wrong (T-05). */
export function quizProblems(questions: Q[]): { questionId: string | null; problem: string }[] {
  if (!questions.length) return [{ questionId: null, problem: 'NO_QUESTIONS' }];
  const out: { questionId: string | null; problem: string }[] = [];
  for (const q of questions) {
    const correct = q.options.filter((o) => o.isCorrect).length;
    if (q.options.length < 2) out.push({ questionId: q.id, problem: 'TOO_FEW_OPTIONS' });
    else if (q.questionType === 'TRUE_FALSE' && q.options.length !== 2) out.push({ questionId: q.id, problem: 'TRUE_FALSE_TWO_OPTIONS' });
    if (q.questionType === 'MULTIPLE_CHOICE' ? correct < 1 : correct !== 1) out.push({ questionId: q.id, problem: q.questionType === 'MULTIPLE_CHOICE' ? 'NEED_A_CORRECT' : 'NEED_ONE_CORRECT' });
  }
  return out;
}

const live = { deletedAt: null };
const fixed = (d: Prisma.Decimal | null) => (d == null ? null : d.toFixed(2));

/** Quiz builder (T-05). Attempts keep a frozen snapshot, so edits never change past results. */
@Injectable()
export class QuizzesService {
  constructor(private readonly prisma: PrismaService) {}

  createFor(tx: Tx, nodeId: string, courseId: string) {
    return tx.quiz.create({ data: { nodeId, courseId } });
  }

  async studio(id: string) {
    const quiz = await this.prisma.db.quiz.findUnique({
      where: { id },
      include: { node: { select: { title: true, status: true } }, questions: { where: live, include: { options: { where: live } } } },
    });
    if (!quiz) throw new AppError('NOT_FOUND');
    const sort = <T extends { sortKey: string }>(a: T[]) => [...a].sort((x, y) => (x.sortKey < y.sortKey ? -1 : 1));
    return {
      id: quiz.id, nodeId: quiz.nodeId, courseId: quiz.courseId, title: quiz.node.title, status: quiz.node.status,
      passPercent: fixed(quiz.passPercent), shuffleQuestions: quiz.shuffleQuestions, shuffleOptions: quiz.shuffleOptions,
      showCorrectAnswers: quiz.showCorrectAnswers, timeLimitSeconds: quiz.timeLimitSeconds, maxAttempts: quiz.maxAttempts,
      version: quiz.version, lockVersion: quiz.lockVersion,
      questions: sort(quiz.questions).map((q) => ({
        id: q.id, questionType: q.questionType, prompt: q.prompt, explanation: q.explanation, mediaAssetId: q.mediaAssetId, points: fixed(q.points), sortKey: q.sortKey,
        options: sort(q.options).map((o) => ({ id: o.id, label: o.label, isCorrect: o.isCorrect, sortKey: o.sortKey })),
      })),
      problems: quizProblems(quiz.questions),
    };
  }

  async updateSettings(ctx: RequestCtx, id: string, d: QuizSettingsDto) {
    const { lockVersion, ...data } = d;
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const r = await tx.quiz.updateMany({ where: { id, lockVersion }, data: { ...data, version: { increment: 1 }, lockVersion: { increment: 1 } } });
        if (r.count === 0) throw new AppError((await tx.quiz.count({ where: { id } })) ? 'STALE_WRITE' : 'NOT_FOUND');
      },
      { action: 'QUIZ_UPDATED' },
    );
    return this.studio(id);
  }

  async addQuestion(ctx: RequestCtx, quizId: string, d: QuestionDto) {
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const { options, ...q } = d;
        // DB: NODE_DELETED (quiz deleted), media must be an IMAGE of this course.
        const question = await tx.quizQuestion.create({ data: { ...this.questionData(q), quizId } });
        await tx.quizOption.createMany({ data: options.map((o) => ({ questionId: question.id, label: o.label, isCorrect: o.isCorrect, sortKey: o.sortKey })) });
        await this.bump(tx, quizId);
      },
      { action: 'QUIZ_QUESTION_ADDED' },
    );
    return this.studio(quizId);
  }

  async updateQuestion(ctx: RequestCtx, questionId: string, d: QuestionDto) {
    const existing = await this.prisma.db.quizQuestion.findFirst({ where: { id: questionId, ...live }, include: { options: { where: live } } });
    if (!existing) throw new AppError('NOT_FOUND');
    const keep = new Set(d.options.filter((o) => o.id).map((o) => o.id!));
    if ([...keep].some((oid) => !existing.options.some((o) => o.id === oid))) throw new AppError('VALIDATION_FAILED', { fields: { options: 'INVALID' } });
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const { options, ...q } = d;
        await tx.quizQuestion.update({ where: { id: questionId }, data: this.questionData(q) });
        const now = new Date();
        const retire = existing.options.filter((o) => !keep.has(o.id)).map((o) => o.id);
        if (retire.length) await tx.quizOption.updateMany({ where: { id: { in: retire } }, data: { deletedAt: now } }); // past attempts reference them
        for (const o of options) {
          const data = { label: o.label, isCorrect: o.isCorrect, sortKey: o.sortKey };
          if (o.id) await tx.quizOption.update({ where: { id: o.id }, data });
          else await tx.quizOption.create({ data: { ...data, questionId } });
        }
        await this.bump(tx, existing.quizId);
      },
      { action: 'QUIZ_QUESTION_UPDATED' },
    );
    return this.studio(existing.quizId);
  }

  async removeQuestion(ctx: RequestCtx, questionId: string) {
    const q = await this.prisma.db.quizQuestion.findFirst({ where: { id: questionId, ...live } });
    if (!q) throw new AppError('NOT_FOUND');
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.quizQuestion.update({ where: { id: questionId }, data: { deletedAt: new Date(), deletedById: ctx.userId } });
        await this.bump(tx, q.quizId);
      },
      { action: 'QUIZ_QUESTION_REMOVED' },
    );
    return this.studio(q.quizId);
  }

  /** Before a QUIZ node publishes: QUIZ_INVALID with the list of problems. */
  async assertPublishable(nodeId: string) {
    const quiz = await this.prisma.db.quiz.findUnique({ where: { nodeId }, include: { questions: { where: live, include: { options: { where: live } } } } });
    const problems = quizProblems(quiz?.questions ?? []);
    if (problems.length) throw new AppError('QUIZ_INVALID', { problems });
  }

  private questionData(q: Omit<QuestionDto, 'options'>) {
    return {
      questionType: q.questionType,
      prompt: q.prompt as Prisma.InputJsonValue,
      explanation: (q.explanation ?? undefined) as Prisma.InputJsonValue | undefined,
      mediaAssetId: q.mediaAssetId ?? null,
      points: q.points ?? 1,
      sortKey: q.sortKey,
    };
  }

  /** quiz.version tags attempts with the content they were taken on. */
  private bump(tx: Tx, quizId: string) {
    return tx.quiz.update({ where: { id: quizId }, data: { version: { increment: 1 } } });
  }
}
