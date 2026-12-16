import { ValidationPipe, type ValidationError } from '@nestjs/common';
import { AppError } from './errors';

// class-validator constraint → field code the web translates (error-codes.md, VALIDATION_FAILED details).
const FIELD_CODE: Record<string, string> = {
  isDefined: 'REQUIRED',
  isNotEmpty: 'REQUIRED',
  minLength: 'TOO_SHORT',
  maxLength: 'TOO_LONG',
  arrayMinSize: 'TOO_SHORT',
  arrayMaxSize: 'TOO_LONG',
  whitelistValidation: 'NOT_ALLOWED',
};

export function fieldErrors(errors: ValidationError[], prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of errors) {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    const names = Object.keys(e.constraints ?? {});
    if (names.length) {
      // A custom validator may name its own code via the `context.code` option.
      const custom = Object.values(e.contexts ?? {}).find((c) => typeof c?.code === 'string')?.code as string | undefined;
      const missing = e.value === undefined || e.value === null || e.value === '';
      out[path] = names.includes('whitelistValidation')
        ? 'NOT_ALLOWED'
        : missing && !names.includes('isOptional')
          ? 'REQUIRED'
          : (custom ?? FIELD_CODE[names.find((n) => FIELD_CODE[n]) ?? ''] ?? 'INVALID');
    }
    Object.assign(out, fieldErrors(e.children ?? [], path));
  }
  return out;
}

/** Pipeline step 6: whitelist + forbid unknown fields, so a client can't send status or totals. */
export const validationPipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  exceptionFactory: (errors) => new AppError('VALIDATION_FAILED', { fields: fieldErrors(errors) }),
});
