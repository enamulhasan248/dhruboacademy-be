import { randomBytes } from 'node:crypto';
import { ParseUUIDPipe } from '@nestjs/common';
import { AppError } from './errors';

/** `@Param('id', IdPipe)`: a malformed id is just a missing resource (404). */
export const IdPipe = new ParseUUIDPipe({ exceptionFactory: () => new AppError('NOT_FOUND') });

/** UUIDv7 (RFC 9562), same format the DB uses; for ids needed before the insert (e.g. S3 keys). */
export function uuidv7(now = Date.now()): string {
  const b = randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** fractional-indexing keys (web, Arch §5): base62, ≤ 64 chars; the DB column is ascii_bin. */
export const SORT_KEY = /^[0-9A-Za-z]{1,64}$/;
