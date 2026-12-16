import { hashPassword, passwordProblem, tempPassword, verifyPassword } from './password';

describe('passwordProblem', () => {
  it.each([
    ['short1234', 'TOO_SHORT'],
    ['x'.repeat(129), 'TOO_LONG'],
    ['Password123', 'TOO_COMMON'],
    ['aaaaaaaaaaaa', 'TOO_COMMON'],
    ['3456789012', 'TOO_COMMON'],
    ['ayesha.rahman-2026', 'TOO_COMMON'],
    ['correct horse battery', null],
  ])('%s → %s', (pw, want) => expect(passwordProblem(pw, 'ayesha.rahman@x.bd')).toBe(want));
});

it('argon2id hash verifies, wrong password and null hash do not', async () => {
  const h = await hashPassword('correct horse battery');
  expect(h).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
  expect(await verifyPassword(h, 'correct horse battery')).toBe(true);
  expect(await verifyPassword(h, 'wrong horse battery')).toBe(false);
  expect(await verifyPassword(null, 'x')).toBe(false);
});

it('temp passwords pass the policy', () => {
  for (let i = 0; i < 20; i++) expect(passwordProblem(tempPassword())).toBeNull();
});
