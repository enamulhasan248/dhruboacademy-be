import { hash, verify } from '@node-rs/argon2';
import { randomInt } from 'node:crypto';

// Arch §6: argon2id, 64 MB, 3 iterations.
const OPTS = { algorithm: 2, memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;
export const MIN_LENGTH = 10;
export const MAX_LENGTH = 128;

export const hashPassword = (pw: string) => hash(pw, OPTS);
export const verifyPassword = (hashed: string | null, pw: string) => (hashed ? verify(hashed, pw).catch(() => false) : Promise.resolve(false));

// Spends the same time as a real check when the email is unknown, so timing doesn't reveal accounts.
let dummy: Promise<string> | undefined;
export async function burnVerify(pw: string) {
  dummy ??= hashPassword('not-a-real-password-0000');
  await verifyPassword(await dummy, pw);
}

// shortcut: ~100 common passwords of 10+ chars plus pattern checks; upgrade to a large breach list (e.g. top 100k) if needed.
const COMMON = new Set(
  `1234567890 0123456789 0987654321 1111111111 1234512345 1q2w3e4r5t 1qaz2wsx3edc qwertyuiop qwerty1234 qwerty12345
  qwertyuiop1 asdfghjkl1 asdfghjkl; zxcvbnm123 password12 password123 password1234 passw0rd12 p@ssword12 p@ssw0rd12
  iloveyou12 iloveyou123 iloveyou1234 abcdefghij abcd123456 abc1234567 abcdef1234 aaaaaaaaaa 123qweasdzxc 1234qwer
  welcome123 welcome1234 football12 football123 baseball12 basketball sunshine12 princess12 superman12 batman1234
  starwars12 dragon1234 monkey1234 letmein123 trustno1234 computer12 internet12 changeme12 changeme123 administrator
  admin12345 admin123456 adminadmin bangladesh bangladesh1 bangladesh12 bangladesh123 dhaka12345 dhaka123456 bdpassword
  shikhi1234 shikhi12345 student123 student1234 teacher123 teacher1234 education1 learning12 qazwsxedc1 1q2w3e4r5t6y
  michael123 jennifer12 jessica123 charlie123 samsung123 nokia12345 google1234 facebook12 facebook123 whatsapp12
  12345678910 11223344556 1122334455 9876543210 0000000000 2222222222 1212121212 1231231231 1234554321 5555555555`
    .split(/\s+/)
    .filter(Boolean),
);

/** null = acceptable; otherwise the VALIDATION_FAILED field code. */
export function passwordProblem(pw: string, email?: string): 'TOO_SHORT' | 'TOO_LONG' | 'TOO_COMMON' | null {
  if (pw.length < MIN_LENGTH) return 'TOO_SHORT';
  if (pw.length > MAX_LENGTH) return 'TOO_LONG';
  const p = pw.toLowerCase();
  if (COMMON.has(p)) return 'TOO_COMMON';
  if (/^(.)\1+$/.test(p)) return 'TOO_COMMON'; // one repeated character
  if ('01234567890123456789'.includes(p) || '98765432109876543210'.includes(p)) return 'TOO_COMMON';
  const local = email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && p.includes(local)) return 'TOO_COMMON';
  return null;
}

/** Temporary password for admin-created accounts (T-01): 14 chars, no look-alike characters. */
export function tempPassword() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from({ length: 14 }, () => abc[randomInt(abc.length)]).join('');
}
