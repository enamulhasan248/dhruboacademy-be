// Home page builder (W3-36): everything below the hero carousel, plus the footer every public page shows.
// Stored as site page 'homepage'. Like the other pages, the API rebuilds the document from these rules, so only
// known fields of the right type and length are stored (trust boundary). The web keeps the same rules in
// features/site/home-page.ts.
import { HASHTAG } from '../courses/courses.dto';
import { CAROUSEL_PAGES, get, MAX_URL, RE, str, type SlotError } from './site-content';

export const HOME = { maxSections: 30, popular: 12, mentors: 8, reviews: 6, courses: 4, items: 8, faq: 10, stats: 4 } as const;
/** Exactly one of each; they can be moved and edited, not removed or hidden. The footer is always last. */
export const REQUIRED = ['popular', 'mentors', 'reviews', 'footer'] as const;
/** Required too, but of types an admin may also add more of: known by their ids. */
export const REQUIRED_IDS = { why: ['features', 'about'], faq: ['faq', 'faq'] } as const;
/** The headline above the carousel and the last words of the page, until an admin changes them. */
export const DEFAULT_HERO = { line1: 'Master HSC Science.', line2: 'Conquer Your Board Exams.', body: 'Recorded classes, PDF notes, MCQ model tests & live mentorship in Bangla and English.' };
export const DEFAULT_CLOSE = { title: 'The sky turns. Dhrubo stays.', body: 'Dhrubo (ধ্রুব) is the Pole Star, the one star that holds still while the others circle it. Pick a course and start from there.' };
export const EXTRA = ['features', 'text', 'imageText', 'courses', 'stats', 'cta', 'faq', 'cards'] as const;
export const FOOTER_PAGES = ['/courses', '/teachers', '/about', '/contact', '/privacy', '/terms', '/refund-policy'] as const;
/** Icons a feature card may use (names of the web's icon set). */
export const ICONS = ['users', 'book', 'file', 'card', 'trophy', 'cert', 'bolt', 'atom', 'flask', 'sigma', 'leaf', 'cpu', 'shield', 'video', 'globe', 'phone', 'star', 'clock', 'chart', 'quiz', 'layers', 'cash'] as const;

type Mode = 'light' | 'dark';
export interface Look { bg: 'page' | 'glass' | 'tint' | 'color'; light: string; dark: string; tone: 'auto' | 'dark' | 'light'; pad: 's' | 'm' | 'l'; width: 'narrow' | 'normal' | 'wide'; align: 'center' | 'left' }

// ---- contrast (WCAG): body text on a custom section colour ----
/** Body text colour by tone: 'dark' = dark text (for light backgrounds). */
export const BODY_INK = { dark: '#334155', light: '#e2e8f0' } as const;
const lum = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((x) => {
    const c = x / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
export const toneFor = (y: Pick<Look, 'tone' | Mode>, m: Mode) => (y.tone !== 'auto' ? y.tone : lum(y[m]) > 0.3 ? 'dark' : 'light');
export const contrastOf = (y: Pick<Look, 'tone' | Mode>, m: Mode) => ratio(y[m], BODY_INK[toneFor(y, m)]);

const HEX = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneOf = <T extends string | number>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
const hex = (v: unknown, fallback: string) => (HEX.test(str(v)) ? str(v).toLowerCase() : fallback);
const arr = (v: unknown) => (Array.isArray(v) ? v : []);

/** Course ids the document points at, so the caller can look them up once before checking. */
export function homeCourseIds(raw: unknown) {
  const ids = new Set<string>();
  for (const s of arr(get(raw, 'sections')).slice(0, HOME.maxSections + 1)) {
    if (['popular', 'courses'].includes(get(s, 'type') as string)) arr(get(s, 'ids')).slice(0, HOME.popular + 1).forEach((x) => ids.add(str(x)));
    for (const l of [get(s, 'btn.link'), ...arr(get(s, 'items')).slice(0, HOME.items + 1).map((x) => get(x, 'link'))])
      if (get(l, 'kind') === 'course') ids.add(str(get(l, 'courseId')));
  }
  ids.delete('');
  return [...ids];
}

/**
 * { page: { bg, light, dark, gap }, hero: { line1, line2, body }, close: { title, body }, sections: [{ id, type, on, kicker, kShow, title, sub, style, …type fields }] }.
 * Drafts may be incomplete; `publish` adds the "must be filled" rules and blocks a custom colour below 3:1.
 * The site is dark only: `light` colours are kept as saved, never shown or checked.
 */
export function checkHomePage(raw: unknown, opts: { publish: boolean; imageOk: (url: string) => boolean; courseOk: (id: string) => boolean }) {
  const errors: Record<string, SlotError> = {};
  const need = opts.publish;
  const text = (at: string, v: unknown, max: number, required = false) => {
    const s = str(v);
    if (s.length > max) errors[at] = 'TOO_LONG';
    else if (required && need && !s) errors[at] = 'REQUIRED';
    return s;
  };
  const image = (at: string, v: unknown, required = false) => {
    const s = str(v);
    if (s && (s.length > MAX_URL || !opts.imageOk(s))) errors[at] = 'IMAGE';
    else if (!s && required && need) errors[at] = 'IMAGE';
    return s;
  };
  const list = (at: string, v: unknown, max: number, min = 0) => {
    const a = arr(v);
    if (a.length > max) errors[at] = 'TOO_MANY';
    else if (need && a.length < min) errors[at] = 'TOO_FEW';
    return a.slice(0, max);
  };
  const link = (at: string, v: unknown, check = true) => {
    const kind = get(v, 'kind');
    if (kind === 'page') {
      const page = str(get(v, 'page'));
      if (check && !(CAROUSEL_PAGES as readonly string[]).includes(page)) errors[at] = 'INVALID';
      return { kind, page };
    }
    if (kind === 'url') {
      const url = str(get(v, 'url'));
      if (check && (url.length > MAX_URL || !RE.url.test(url))) errors[at] = 'URL';
      return { kind, url };
    }
    const courseId = str(get(v, 'courseId'));
    if (check && !opts.courseOk(courseId)) errors[at] = 'COURSE';
    return { kind: 'course', courseId };
  };
  /** Optional button: its link is checked only while it has a label. */
  const button = (at: string, v: unknown, required = false) => {
    const label = text(`${at}.label`, get(v, 'label'), 30, required);
    return { label, link: link(`${at}.link`, get(v, 'link'), !!label) };
  };
  const ids = (at: string, v: unknown, max: number, ok: (id: string) => boolean, code: SlotError) => {
    const out = [...new Set(list(at, v, max).map(str))];
    if (out.some((id) => !ok(id))) errors[at] = code;
    return out;
  };
  const tag = (at: string, v: unknown, required: boolean) => {
    const s = str(v).toLowerCase();
    if (s && !HASHTAG.test(s)) errors[at] = 'INVALID';
    else if (!s && required && need) errors[at] = 'REQUIRED';
    return s;
  };
  const look = (at: string, v: unknown): Look => {
    const y: Look = {
      bg: oneOf(get(v, 'bg'), ['page', 'glass', 'tint', 'color'] as const, 'page'),
      light: hex(get(v, 'light'), '#ffffff'),
      dark: hex(get(v, 'dark'), '#0e1614'),
      tone: oneOf(get(v, 'tone'), ['auto', 'dark', 'light'] as const, 'auto'),
      pad: oneOf(get(v, 'pad'), ['s', 'm', 'l'] as const, 'm'),
      width: oneOf(get(v, 'width'), ['narrow', 'normal', 'wide'] as const, 'normal'),
      align: oneOf(get(v, 'align'), ['center', 'left'] as const, 'center'),
    };
    if (need && y.bg === 'color' && contrastOf(y, 'dark') < 3) errors[`${at}.dark`] = 'CONTRAST';
    return y;
  };

  function section(r: unknown, at: string, id: string) {
    const type = get(r, 'type') as string;
    const required = (REQUIRED as readonly string[]).includes(type);
    if (!required && !(EXTRA as readonly string[]).includes(type)) {
      errors[`${at}.type`] = 'INVALID';
      return null;
    }
    const on = required || (id in REQUIRED_IDS && REQUIRED_IDS[id as keyof typeof REQUIRED_IDS][0] === type) || get(r, 'on') !== false;
    if (type === 'footer') {
      const links = list(`${at}.links`, get(r, 'links'), FOOTER_PAGES.length, 1).map((l, i) => ({
        page: oneOf(get(l, 'page'), FOOTER_PAGES, '/courses'),
        label: text(`${at}.links.${i}.label`, get(l, 'label'), 30, true),
        on: get(l, 'on') !== false,
      }));
      if (need && !links.some((l) => l.on)) errors[`${at}.links`] = 'TOO_FEW';
      return {
        id, type, on,
        tagline: text(`${at}.tagline`, get(r, 'tagline'), 120, true),
        links,
        pay: get(r, 'pay') !== false,
        payNote: text(`${at}.payNote`, get(r, 'payNote'), 60),
        copy: text(`${at}.copy`, get(r, 'copy'), 100, true),
      };
    }
    // The heading is required on extra sections, except a picture with text (its picture leads).
    const head = {
      kicker: text(`${at}.kicker`, get(r, 'kicker'), 40),
      kShow: oneOf(get(r, 'kShow'), ['both', 'dark', 'none'] as const, 'both'),
      title: text(`${at}.title`, get(r, 'title'), 80, !required && type !== 'imageText'),
      sub: text(`${at}.sub`, get(r, 'sub'), 160),
      style: look(`${at}.style`, get(r, 'style')),
    };
    const base = { id, type, on, ...head };
    const cols = () => oneOf(Number(get(r, 'cols')), [2, 3, 4] as const, 3);
    const items = <T>(max: number, f: (x: unknown, at: string) => T) => list(`${at}.items`, get(r, 'items'), max, 1).map((x, i) => f(x, `${at}.items.${i}`));
    const pair = (p: string, required = false) => ({ light: image(`${at}.${p}.light`, get(r, `${p}.light`), required), dark: image(`${at}.${p}.dark`, get(r, `${p}.dark`)) });
    switch (type) {
      case 'popular': {
        const mode = oneOf(get(r, 'mode'), ['auto', 'manual', 'tag'] as const, 'auto');
        const out = ids(`${at}.ids`, get(r, 'ids'), HOME.popular, opts.courseOk, 'COURSE');
        if (need && mode === 'manual' && !out.length) errors[`${at}.ids`] = 'TOO_FEW';
        return { ...base, mode, ids: out, tag: tag(`${at}.tag`, get(r, 'tag'), mode === 'tag'), chips: get(r, 'chips') !== false };
      }
      case 'mentors':
      case 'reviews': {
        const mode = oneOf(get(r, 'mode'), ['auto', 'manual'] as const, 'auto');
        const out = ids(`${at}.ids`, get(r, 'ids'), type === 'mentors' ? HOME.mentors : HOME.reviews, (x) => UUID.test(x), 'INVALID');
        if (need && mode === 'manual' && !out.length) errors[`${at}.ids`] = 'TOO_FEW';
        return { ...base, mode, ids: out };
      }
      case 'courses': {
        const mode = oneOf(get(r, 'mode'), ['manual', 'tag'] as const, 'tag');
        const out = ids(`${at}.ids`, get(r, 'ids'), HOME.courses, opts.courseOk, 'COURSE');
        if (need && mode === 'manual' && !out.length) errors[`${at}.ids`] = 'TOO_FEW';
        return { ...base, mode, ids: out, tag: tag(`${at}.tag`, get(r, 'tag'), mode === 'tag'), count: oneOf(Number(get(r, 'count')), [3, 4] as const, 3) };
      }
      case 'features':
        return {
          ...base, cols: cols(),
          items: items(HOME.items, (x, a) => ({ icon: oneOf(get(x, 'icon'), ICONS, 'star'), t: text(`${a}.t`, get(x, 't'), 40, true), s: text(`${a}.s`, get(x, 's'), 70) })),
          img: pair('img'),
          side: { light: get(r, 'side.light') === true, dark: get(r, 'side.dark') === true },
        };
      case 'text':
        return { ...base, body: text(`${at}.body`, get(r, 'body'), 1200, true), btn: button(`${at}.btn`, get(r, 'btn')) };
      case 'imageText':
        return { ...base, body: text(`${at}.body`, get(r, 'body'), 800), img: pair('img', true), alt: text(`${at}.alt`, get(r, 'alt'), 120, true), side: oneOf(get(r, 'side'), ['left', 'right'] as const, 'right'), btn: button(`${at}.btn`, get(r, 'btn')) };
      case 'stats':
        return { ...base, items: items(HOME.stats, (x, a) => ({ v: text(`${a}.v`, get(x, 'v'), 12, true), l: text(`${a}.l`, get(x, 'l'), 40, true) })) };
      case 'cta':
        return { ...base, btn: button(`${at}.btn`, get(r, 'btn'), true) };
      case 'faq':
        return { ...base, items: items(HOME.faq, (x, a) => ({ q: text(`${a}.q`, get(x, 'q'), 120, true), a: text(`${a}.a`, get(x, 'a'), 400, true) })) };
      default: // cards
        return {
          ...base, cols: cols(),
          items: items(HOME.items, (x, a) => ({ img: image(`${a}.img`, get(x, 'img')), t: text(`${a}.t`, get(x, 't'), 40, true), s: text(`${a}.s`, get(x, 's'), 90), link: link(`${a}.link`, get(x, 'link')) })),
        };
    }
  }

  const seen = new Set<string>();
  const sections = list('sections', get(raw, 'sections'), HOME.maxSections).flatMap((r, i) => {
    let id = str(get(r, 'id')).slice(0, 40) || `s${i}`;
    if (seen.has(id)) id = `${id.slice(0, 34)}-${i}`;
    seen.add(id);
    const s = section(r, `sections.${i}`, id);
    return s ? [s] : [];
  });
  for (const t of REQUIRED) {
    const n = sections.filter((s) => s.type === t).length;
    if (n !== 1) errors[`required.${t}`] = n ? 'TOO_MANY' : 'REQUIRED';
  }
  for (const [id, [type, name]] of Object.entries(REQUIRED_IDS)) if (!sections.some((s) => s.id === id && s.type === type)) errors[`required.${name}`] = 'REQUIRED';
  if (sections.at(-1)?.type !== 'footer') errors['required.footer'] ??= 'INVALID';
  const page = {
    bg: oneOf(get(raw, 'page.bg'), ['brand', 'solid'] as const, 'brand'),
    light: hex(get(raw, 'page.light'), '#f4f7fb'),
    dark: hex(get(raw, 'page.dark'), '#060a09'),
    gap: oneOf(get(raw, 'page.gap'), ['s', 'm', 'l'] as const, 'm'),
  };
  // Missing altogether: a page saved before they could be edited.
  const hero = get(raw, 'hero') ? { line1: text('hero.line1', get(raw, 'hero.line1'), 60, true), line2: text('hero.line2', get(raw, 'hero.line2'), 60), body: text('hero.body', get(raw, 'hero.body'), 160) } : DEFAULT_HERO;
  const close = get(raw, 'close') ? { title: text('close.title', get(raw, 'close.title'), 80, true), body: text('close.body', get(raw, 'close.body'), 240) } : DEFAULT_CLOSE;
  return { content: { page, hero, close, sections } as Record<string, unknown>, errors };
}
