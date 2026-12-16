import { createHash, randomBytes } from 'node:crypto';

/** 256-bit random value, URL-safe; only its sha256 is stored (Arch §6). */
export const randomToken = () => randomBytes(32).toString('base64url');
export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
