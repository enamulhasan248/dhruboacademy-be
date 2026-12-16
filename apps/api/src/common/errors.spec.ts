import { HttpException, NotFoundException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { AppError, toErrorResponse } from './errors';

// Shape of a trigger error through Prisma 7 + mariadb adapter (probed on MySQL 8.4).
const dbError = (code: number, message: string, prismaCode = 'P2039') => ({
  name: 'PrismaClientKnownRequestError',
  code: prismaCode,
  message: `Invalid invocation … Database error. Code: \`${code}\`. Message: \`${message}\``,
  meta: { driverAdapterError: { cause: { code, originalMessage: message } } },
});

describe('toErrorResponse', () => {
  it('AppError uses the shared status table', () => {
    expect(toErrorResponse(new AppError('ACCOUNT_LOCKED', { lockedUntil: 'x' }))).toEqual({
      status: 423,
      body: { code: 'ACCOUNT_LOCKED', message: 'ACCOUNT_LOCKED', details: { lockedUntil: 'x' } },
      unexpected: false,
    });
    expect(new AppError('STALE_WRITE').status).toBe(409);
  });

  it('keeps DB SIGNAL codes with their mapped status', () => {
    expect(toErrorResponse(dbError(1644, 'NOT_ENROLLED: student is not enrolled'))).toMatchObject({
      status: 403,
      body: { code: 'NOT_ENROLLED', message: 'student is not enrolled' },
      unexpected: false,
    });
    expect(toErrorResponse(dbError(1644, 'COUPON_EXHAUSTED: no uses left')).status).toBe(409);
  });

  it('flags codes the API should never trigger as unexpected 500s, code kept', () => {
    expect(toErrorResponse(dbError(1644, 'LEDGER_APPEND_ONLY: no edits'))).toMatchObject({
      status: 500,
      body: { code: 'LEDGER_APPEND_ONLY' },
      unexpected: true,
    });
  });

  it('duplicate key, CHECK and FK violations', () => {
    expect(toErrorResponse({ code: 'P2002', message: 'Unique constraint failed' }).body.code).toBe('DUPLICATE');
    expect(toErrorResponse(dbError(3819, "Check constraint 'chk_x' is violated.")).body).toMatchObject({ code: 'INVALID_DATA' });
    expect(toErrorResponse(dbError(1452, 'Cannot add or update a child row')).status).toBe(422);
  });

  it('Nest exceptions: 404, hidden 403 → 404, 429', () => {
    expect(toErrorResponse(new NotFoundException()).body.code).toBe('NOT_FOUND');
    expect(toErrorResponse(new HttpException('x', 403))).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    expect(toErrorResponse(new ThrottlerException()).status).toBe(429);
  });

  it('anything else is INTERNAL_ERROR without leaking the message', () => {
    for (const e of [new Error('ECONNREFUSED: connect 127.0.0.1'), 'boom', null]) {
      expect(toErrorResponse(e)).toEqual({ status: 500, body: { code: 'INTERNAL_ERROR', message: 'Unexpected error' }, unexpected: true });
    }
  });
});
