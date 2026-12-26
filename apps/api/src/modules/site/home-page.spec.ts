import { checkHomePage, contrastOf, homeCourseIds } from './home-page';
import { imageRule } from './site-content';

const C1 = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const R1 = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d';
const own = 'https://api.dhruboacademy.tech/api/v1/media/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c/public';
const opts = (publish = true) => ({ publish, imageOk: imageRule('https://api.dhruboacademy.tech'), courseOk: (id: string) => id === C1 });
const style = { bg: 'page', light: '#ffffff', dark: '#0e1614', tone: 'auto', pad: 'm', width: 'normal', align: 'center' };
const head = { kicker: '', kShow: 'both', title: 'T', sub: '', style };
const footer = { id: 'footer', type: 'footer', on: true, tagline: 'Tag', links: [{ page: '/courses', label: 'Courses', on: true }], pay: true, payNote: '', copy: '© 2026' };
const req = [
  { id: 'popular', type: 'popular', on: true, ...head, mode: 'manual', ids: [C1], tag: '', chips: true },
  { id: 'mentors', type: 'mentors', on: true, ...head, mode: 'auto', ids: [] },
  { id: 'reviews', type: 'reviews', on: true, ...head, mode: 'manual', ids: [R1] },
];
/** About us and the FAQ: required too, known by their ids. */
const fixed = [
  { id: 'why', type: 'features', on: true, ...head, cols: 2, items: [{ icon: 'star', t: 'A', s: '' }], img: { light: '', dark: '' }, side: { light: false, dark: false } },
  { id: 'faq', type: 'faq', on: true, ...head, items: [{ q: 'Q', a: 'A' }] },
];
const texts = { hero: { line1: 'One', line2: '', body: '' }, close: { title: 'End', body: '' } };
const doc = (...extra: unknown[]) => ({ page: { bg: 'brand', light: '#f4f7fb', dark: '#060a09', gap: 'm' }, ...texts, sections: [...req, ...extra, ...fixed, footer] });

it('accepts a complete page and drops unknown fields', () => {
  const cta = { id: 'c', type: 'cta', on: true, ...head, btn: { label: 'Go', link: { kind: 'page', page: '/courses' } }, evil: '<script>' };
  const r = checkHomePage(doc(cta), opts());
  expect(r.errors).toEqual({});
  expect((r.content.sections as object[])[3]).not.toHaveProperty('evil');
  expect((r.content.sections as object[])[3]).toEqual({ ...cta, evil: undefined });
});

it('keeps the required sections: once each, never hidden, footer last', () => {
  const r = checkHomePage({ sections: [{ ...req[0], on: false }, ...fixed, footer, req[1]] }, opts(false));
  expect(r.errors).toEqual({ 'required.reviews': 'REQUIRED', 'required.footer': 'INVALID' });
  expect((r.content.sections as { on: boolean }[])[0].on).toBe(true);
  expect(checkHomePage({ sections: [...req, req[0], ...fixed, footer] }, opts(false)).errors).toEqual({ 'required.popular': 'TOO_MANY' });
});

it('rejects unknown courses, bad ids, foreign images, bad links and unknown types', () => {
  const cards = { id: 'k', type: 'cards', on: true, ...head, cols: 3, items: [{ img: 'https://evil.example/a.jpg', t: 'A', s: '', link: { kind: 'url', url: 'javascript:alert(1)' } }] };
  const r = checkHomePage({ sections: [{ ...req[0], ids: ['nope'] }, { ...req[1], ids: ['x'] }, req[2], cards, { id: 'z', type: 'video' }, ...fixed, footer] }, opts(false));
  expect(r.errors).toEqual({ 'sections.0.ids': 'COURSE', 'sections.1.ids': 'INVALID', 'sections.3.items.0.img': 'IMAGE', 'sections.3.items.0.link': 'URL', 'sections.4.type': 'INVALID' });
  expect((r.content.sections as unknown[]).length).toBe(7);
});

it('drafts may be incomplete; publishing needs the content filled', () => {
  const text = { id: 't', type: 'text', on: true, ...head, title: '', body: '', btn: { label: '', link: { kind: 'url', url: 'https://' } } };
  const img = { id: 'i', type: 'imageText', on: true, ...head, title: '', body: '', img: { light: '', dark: '' }, alt: '', side: 'left', btn: { label: '' } };
  expect(checkHomePage(doc(text, img), opts(false)).errors).toEqual({});
  expect(checkHomePage(doc(text, img), opts(true)).errors).toEqual({ 'sections.3.title': 'REQUIRED', 'sections.3.body': 'REQUIRED', 'sections.4.img.light': 'IMAGE', 'sections.4.alt': 'REQUIRED' });
  const manual = { ...req[2], ids: [] };
  expect(checkHomePage({ sections: [req[0], req[1], manual, ...fixed, footer] }, opts(true)).errors).toEqual({ 'sections.2.ids': 'TOO_FEW' });
});

it('requires About us and the FAQ by id: never hidden, and a second FAQ may come and go', () => {
  expect(checkHomePage({ sections: [...req, { ...fixed[0], id: 'other' }, footer] }, opts(false)).errors).toEqual({ 'required.about': 'REQUIRED', 'required.faq': 'REQUIRED' });
  const r = checkHomePage({ sections: [...req, ...fixed.map((s) => ({ ...s, on: false })), { ...fixed[1], id: 'faq-2', on: false }, footer] }, opts(false));
  expect(r.errors).toEqual({});
  expect((r.content.sections as { on: boolean }[]).slice(3, 6).map((s) => s.on)).toEqual([true, true, false]);
});

it('headline and closing block: the built-in text when missing, their first lines needed to publish', () => {
  const { hero: _h, close: _c, ...old } = doc();
  const r = checkHomePage(old, opts());
  expect(r.errors).toEqual({});
  expect(r.content).toMatchObject({ hero: { line1: 'Master HSC Science.' }, close: { title: 'The sky turns. Dhrubo stays.' } });
  const empty = { ...doc(), hero: { line1: ' ', line2: '', body: '' }, close: { title: '', body: 'x'.repeat(241) } };
  expect(checkHomePage(empty, opts()).errors).toEqual({ 'hero.line1': 'REQUIRED', 'close.title': 'REQUIRED', 'close.body': 'TOO_LONG' });
  expect(checkHomePage({ ...empty, close: { title: '', body: '' } }, opts(false)).errors).toEqual({});
});

it('blocks publishing a custom colour below 3:1 contrast; the light colour is not shown any more', () => {
  const stats = { id: 's', type: 'stats', on: true, ...head, style: { ...style, bg: 'color', light: '#e2e8f0', dark: '#e2e8f0', tone: 'light' }, items: [{ v: '1', l: 'One' }] };
  expect(checkHomePage(doc(stats), opts(true)).errors).toEqual({ 'sections.3.style.dark': 'CONTRAST' });
  expect(checkHomePage(doc({ ...stats, style: { ...stats.style, dark: '#1e1b4b' } }), opts(true)).errors).toEqual({});
  expect(checkHomePage(doc(stats), opts(false)).errors).toEqual({});
  expect(contrastOf({ tone: 'auto', light: '#1e1b4b', dark: '#1e1b4b' }, 'light')).toBeGreaterThan(4.5);
});

it('lists the course ids to look up', () => {
  const cta = { type: 'cta', btn: { label: 'x', link: { kind: 'course', courseId: 'c2' } } };
  expect(homeCourseIds(doc(cta)).sort()).toEqual([C1, 'c2'].sort());
  expect(homeCourseIds(null)).toEqual([]);
});

it('accepts own uploaded images', () => {
  const it_ = { id: 'i', type: 'imageText', on: true, ...head, body: '', img: { light: own, dark: '/art/preview-dark.jpg' }, alt: 'A', side: 'left', btn: { label: '', link: { kind: 'page', page: '/courses' } } };
  expect(checkHomePage(doc(it_), opts()).errors).toEqual({});
});
