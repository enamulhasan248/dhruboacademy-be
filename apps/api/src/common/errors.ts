import { HttpException } from '@nestjs/common';
import { mapDbError } from '@shikhi/db';
import { httpStatusOf, isErrorCode, type ErrorCode } from '@shikhi/shared';

/** Error the API raises itself; status comes from the shared table (error-codes.md). */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly details?: unknown,
    message?: string,
  ) {
    super(message ?? code);
  }
  get status() {
    return httpStatusOf(this.code);
  }
}

export interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

type PrismaLike = {
  code?: string;
  message?: string;
  meta?: { driverAdapterError?: { cause?: { code?: number; originalMessage?: string } } };
};

const NEST_STATUS_CODE: Record<number, ErrorCode> = {
  400: 'VALIDATION_FAILED', // malformed JSON body
  401: 'UNAUTHORIZED',
  403: 'NOT_FOUND', // hidden areas never answer 403 (D-011)
  404: 'NOT_FOUND',
  413: 'VALIDATION_FAILED',
  429: 'RATE_LIMITED',
};

/** Any thrown value → status + body. DB SIGNAL codes keep their code (Arch §4 Errors). */
export function toErrorResponse(e: unknown): { status: number; body: ErrorBody; unexpected: boolean } {
  if (e instanceof AppError) return { status: e.status, body: { code: e.code, message: e.message, details: e.details }, unexpected: false };
  if (e instanceof HttpException) {
    const status = e.getStatus();
    const code = NEST_STATUS_CODE[status] ?? 'INTERNAL_ERROR';
    return { status: httpStatusOf(code), body: { code, message: e.message }, unexpected: code === 'INTERNAL_ERROR' };
  }
  const p = (e ?? {}) as PrismaLike;
  const cause = p.meta?.driverAdapterError?.cause;
  if (p.code === 'P2002' || cause?.code === 1062) return db('DUPLICATE', 'Already exists');
  if (cause?.code === 3819 || cause?.code === 1452) return db('INVALID_DATA', cause.originalMessage ?? 'Invalid data');
  const mapped = mapDbError(cause?.originalMessage ? { message: cause.originalMessage } : e);
  if (mapped && isErrorCode(mapped.code)) {
    const status = httpStatusOf(mapped.code);
    // Codes in the "500 (bug)" row: the API tried something the DB forbids.
    return { status, body: { code: mapped.code, message: mapped.message.replace(/`$/, '') }, unexpected: status >= 500 };
  }
  return { status: 500, body: { code: 'INTERNAL_ERROR', message: 'Unexpected error' }, unexpected: true };
}

const db = (code: ErrorCode, message: string) => ({ status: httpStatusOf(code), body: { code, message }, unexpected: false });
