import { ValidationError } from 'class-validator';
import { loadEnv } from '../config/env';
import { pickLocale } from './request-context.middleware';
import { fieldErrors } from './validation';

const err = (property: string, constraints: Record<string, string>, value: unknown, children: ValidationError[] = []) =>
  Object.assign(new ValidationError(), { property, constraints, value, children });

describe('fieldErrors', () => {
  it('maps constraints to field codes, nested paths with dots', () => {
    expect(
      fieldErrors([
        err('email', { isEmail: 'x' }, 'x'),
        err('password', { minLength: 'x' }, 'short'),
        err('status', { whitelistValidation: 'x' }, 'PAID'),
        err('title', { maxLength: 'y', isNotEmpty: 'x' }, ''),
        err('reason', { isString: 'x', maxLength: 'y' }, undefined),
        Object.assign(new ValidationError(), { property: 'options', children: [err('0', {}, {}, [err('label', { isDefined: 'x' }, undefined)])] }),
      ]),
    ).toEqual({ email: 'INVALID', password: 'TOO_SHORT', status: 'NOT_ALLOWED', title: 'REQUIRED', reason: 'REQUIRED', 'options.0.label': 'REQUIRED' });
  });
});

describe('pickLocale', () => {
  const req = (h: Record<string, string>, cookies: Record<string, string> = {}) => ({ get: (k: string) => h[k.toLowerCase()], cookies }) as never;
  it('x-locale > cookie > Accept-Language > en', () => {
    expect(pickLocale(req({ 'x-locale': 'bn', 'accept-language': 'en' }))).toBe('bn');
    expect(pickLocale(req({}, { NEXT_LOCALE: 'bn' }))).toBe('bn');
    expect(pickLocale(req({ 'accept-language': 'bn-BD,bn;q=0.9,en;q=0.8' }))).toBe('bn');
    expect(pickLocale(req({ 'accept-language': 'en-US', 'x-locale': 'fr' }))).toBe('en');
  });
});

describe('loadEnv', () => {
  it('names bad variables without printing their values', () => {
    expect(() => loadEnv({ DATABASE_URL: 'postgres://secret-pass@x' })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ DATABASE_URL: 'postgres://secret-pass@x' })).not.toThrow(/secret-pass/);
  });
});
