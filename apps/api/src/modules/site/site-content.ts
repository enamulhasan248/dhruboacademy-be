// Content of the admin-editable pages (W3-28…30). The API rebuilds every saved document from this
// schema, so only known slots of the right type and length are ever stored (trust boundary).
// The web keeps the same limits in features/site/content.ts.

/** 'home' = hero carousel (W3-31); 'homepage' = everything below it plus the footer (W3-36, home-page.ts). */
export const SITE_PAGES = ['about', 'contact', 'home', 'homepage'] as const;
export type SitePageId = (typeof SITE_PAGES)[number];
export const isSitePage = (p: string): p is SitePageId => (SITE_PAGES as readonly string[]).includes(p);

type TextSlot = [path: string, max: number, optional?: boolean];
type SharedSlot = [path: string, kind: 'email' | 'phone' | 'url' | 'bool' | 'image', required?: boolean];

type SlotPage = 'about' | 'contact';
const TEXT: Record<SlotPage, TextSlot[]> = {
  about: [
    ['kicker', 40], ['title', 40], ['highlight', 24], ['p1', 320], ['p2', 200, true], ['image.alt', 140],
    ['caption', 48, true], ['chips.0', 40, true], ['chips.1', 40, true], ['chips.2', 40, true],
    ...[0, 1, 2, 3].flatMap((i): TextSlot[] => [[`stats.${i}.title`, 36], [`stats.${i}.text`, 70]]),
  ],
  contact: [['kicker', 24], ['title', 40], ['intro', 160], ['location', 60], ['note', 120], ['strip', 120, true]],
};
const SHARED: Record<SlotPage, SharedSlot[]> = {
  about: [['storyUrl', 'url'], ['image.light', 'image', true], ['image.dark', 'image']],
  contact: [['email', 'email', true], ['phone', 'phone', true], ['whatsapp', 'bool'], ['mapUrl', 'url']],
};

export const RE = {
  email: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/,
  phone: /^\+?880[\s-]?1\d{3}[\s-]?\d{6}$/,
  url: /^https:\/\/[^\s<>"]+\.[^\s<>"]+$/,
};
export const MAX_URL = 500;

export type SlotError = 'REQUIRED' | 'TOO_LONG' | 'EMAIL' | 'PHONE' | 'URL' | 'IMAGE' | 'COURSE' | 'TOO_MANY' | 'TOO_FEW' | 'INVALID' | 'CONTRAST';

export const get = (o: unknown, path: string): unknown =>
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
export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Checks and rebuilds a page document. English text is required; Bangla was removed from the platform
 * (2026-12-18), so `bn` is kept only as stored. `imageOk` says whether an image URL is one we serve.
 */
export function checkContent(page: Exclude<SitePageId, 'homepage'>, raw: unknown, opts: { publish: boolean; imageOk: (url: string) => boolean; courseOk?: (id: string) => boolean }) {
  if (page === 'home') return checkCarousel(raw, opts);
  const content: Record<string, unknown> = {};
  const errors: Record<string, SlotError> = {};
  for (const [path, max, optional] of TEXT[page]) {
    const v = get(raw, path);
    const out = { en: str(get(v, 'en')), bn: str(get(v, 'bn')) };
    set(content, path, out);
    for (const l of ['en', 'bn'] as const) {
      if (!out[l] && !optional && l === 'en') errors[`${path}|${l}`] = 'REQUIRED';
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

// ---- Home carousel (W1-01 / W3-31) ----
export const CAROUSEL = { maxSlides: 20, maxShown: 6, minInterval: 3, maxInterval: 15, altMax: 120 } as const;
/** Site pages a slide may open (web routes, locale added by the web). */
export const CAROUSEL_PAGES = ['/courses', '/teachers', '/about', '/contact', '/register'] as const;

/**
 * { interval, slides: [{ id, type: 'course'|'promo', courseId?, on, img: { light, dark }, alt, link }] }
 * link = { kind: 'course', courseId } | { kind: 'page', page } | { kind: 'url', url }.
 * Course slides may leave images empty (the course thumbnail is used). Publishing needs 1–6 shown slides.
 */
function checkCarousel(raw: unknown, opts: { publish: boolean; imageOk: (url: string) => boolean; courseOk?: (id: string) => boolean }) {
  const errors: Record<string, SlotError> = {};
  const courseOk = opts.courseOk ?? (() => true);
  const n = Number(get(raw, 'interval'));
  const interval = Number.isInteger(n) && n >= CAROUSEL.minInterval && n <= CAROUSEL.maxInterval ? n : 6;
  const list = get(raw, 'slides');
  const slides = (Array.isArray(list) ? list : []).slice(0, CAROUSEL.maxSlides + 1).map((r, i) => {
    const at = `slides.${i}`;
    const type = get(r, 'type') === 'promo' ? 'promo' : 'course';
    const courseId = type === 'course' ? str(get(r, 'courseId')) : '';
    if (type === 'course' && !courseOk(courseId)) errors[`${at}.courseId`] = 'COURSE';
    const img = { light: str(get(r, 'img.light')), dark: str(get(r, 'img.dark')) };
    for (const w of ['light', 'dark'] as const) if (img[w] && (img[w].length > MAX_URL || !opts.imageOk(img[w]))) errors[`${at}.img.${w}`] = 'IMAGE';
    if (type === 'promo' && !img.light) errors[`${at}.img.light`] = 'IMAGE';
    const alt = str(get(r, 'alt'));
    if (alt.length > CAROUSEL.altMax) errors[`${at}.alt`] = 'TOO_LONG';
    else if (type === 'promo' && !alt) errors[`${at}.alt`] = 'REQUIRED';
    const kind = get(r, 'link.kind');
    let link: Record<string, string>;
    if (kind === 'page') {
      const page = str(get(r, 'link.page'));
      if (!(CAROUSEL_PAGES as readonly string[]).includes(page)) errors[`${at}.link`] = 'INVALID';
      link = { kind, page };
    } else if (kind === 'url') {
      const url = str(get(r, 'link.url'));
      if (url.length > MAX_URL || !RE.url.test(url)) errors[`${at}.link`] = 'URL';
      link = { kind, url };
    } else {
      const id = str(get(r, 'link.courseId')) || courseId;
      if (!courseOk(id)) errors[`${at}.link`] = 'COURSE';
      link = { kind: 'course', courseId: id };
    }
    const id = str(get(r, 'id')).slice(0, 40) || `s${i}`;
    return { id, type, ...(type === 'course' && { courseId }), on: get(r, 'on') !== false, img, alt, link };
  });
  if (slides.length > CAROUSEL.maxSlides) errors.slides = 'TOO_MANY';
  const shown = slides.filter((s) => s.on).length;
  if (opts.publish && shown < 1) errors.slides = 'TOO_FEW';
  if (shown > CAROUSEL.maxShown) errors.slides = 'TOO_MANY';
  return { content: { interval, slides } as Record<string, unknown>, errors };
}

/** Default art shipped with the web app, or an image uploaded here (stable public media link). */
export const imageRule = (apiPublicUrl: string) => {
  const own = new RegExp(`^${apiPublicUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/v1/media/[0-9a-f-]{36}/public$`);
  return (url: string) => /^\/art\/[a-z0-9-]+\.(jpg|png|webp)$/.test(url) || own.test(url);
};
