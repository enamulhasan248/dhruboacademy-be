// Content of the admin-editable pages (W3-28…30). The API rebuilds every saved document from this
// schema, so only known slots of the right type and length are ever stored (trust boundary).
// The web keeps the same limits in features/site/content.ts.

export const SITE_PAGES = ['about', 'contact'] as const;
export type SitePageId = (typeof SITE_PAGES)[number];
export const isSitePage = (p: string): p is SitePageId => (SITE_PAGES as readonly string[]).includes(p);

type TextSlot = [path: string, max: number, optional?: boolean];
type SharedSlot = [path: string, kind: 'email' | 'phone' | 'url' | 'bool' | 'image', required?: boolean];

const TEXT: Record<SitePageId, TextSlot[]> = {
  about: [
    ['kicker', 40], ['title', 40], ['highlight', 24], ['p1', 320], ['p2', 200, true], ['image.alt', 140],
    ['caption', 48, true], ['chips.0', 40, true], ['chips.1', 40, true], ['chips.2', 40, true],
    ...[0, 1, 2, 3].flatMap((i): TextSlot[] => [[`stats.${i}.title`, 36], [`stats.${i}.text`, 70]]),
  ],
  contact: [['kicker', 24], ['title', 40], ['intro', 160], ['location', 60], ['note', 120], ['strip', 120, true]],
};
const SHARED: Record<SitePageId, SharedSlot[]> = {
  about: [['storyUrl', 'url'], ['image.light', 'image', true], ['image.dark', 'image']],
  contact: [['email', 'email', true], ['phone', 'phone', true], ['whatsapp', 'bool'], ['mapUrl', 'url']],
};

const RE = {
  email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
  phone: /^\+?880[\s-]?1\d{3}[\s-]?\d{6}$/,
  url: /^https:\/\/[^\s<>"]+\.[^\s<>"]+$/,
};
const MAX_URL = 500;

export type SlotError = 'REQUIRED' | 'REQUIRED_BN' | 'TOO_LONG' | 'EMAIL' | 'PHONE' | 'URL' | 'IMAGE';

const get = (o: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((a, k) => (a !== null && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o);
function set(o: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split('.');
  let x = o;
  keys.slice(0, -1).forEach((k, i) => {
    x[k] ??= /^\d+$/.test(keys[i + 1]) ? [] : {};
    x = x[k] as Record<string, unknown>;
  });
  x[keys[keys.length - 1]] = value;
}
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Checks and rebuilds a page document. Drafts need the English text; publishing also needs every
 * Bangla slot (same rule as the editor). `imageOk` says whether an image URL is one we serve.
 */
export function checkContent(page: SitePageId, raw: unknown, opts: { publish: boolean; imageOk: (url: string) => boolean }) {
  const content: Record<string, unknown> = {};
  const errors: Record<string, SlotError> = {};
  for (const [path, max, optional] of TEXT[page]) {
    const v = get(raw, path);
    const out = { en: str(get(v, 'en')), bn: str(get(v, 'bn')) };
    set(content, path, out);
    for (const l of ['en', 'bn'] as const) {
      if (!out[l] && !optional && (l === 'en' || opts.publish)) errors[`${path}|${l}`] = l === 'en' ? 'REQUIRED' : 'REQUIRED_BN';
      else if (out[l].length > max) errors[`${path}|${l}`] = 'TOO_LONG';
    }
  }
  for (const [path, kind, required] of SHARED[page]) {
    const v = get(raw, path);
    if (kind === 'bool') {
      set(content, path, v === true);
      continue;
    }
    const s = str(v);
    set(content, path, s);
    if (!s) {
      if (required) errors[path] = kind === 'image' ? 'IMAGE' : 'REQUIRED';
    } else if (s.length > MAX_URL) errors[path] = 'TOO_LONG';
    else if (kind === 'image' ? !opts.imageOk(s) : !RE[kind].test(s)) errors[path] = kind === 'image' ? 'IMAGE' : (kind.toUpperCase() as SlotError);
  }
  return { content, errors };
}

/** Default art shipped with the web app, or an image uploaded here (stable public media link). */
export const imageRule = (apiPublicUrl: string) => {
  const own = new RegExp(`^${apiPublicUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/v1/media/[0-9a-f-]{36}/public$`);
  return (url: string) => /^\/art\/[a-z0-9-]+\.(jpg|png|webp)$/.test(url) || own.test(url);
};
