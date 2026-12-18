import { checkContent, imageRule } from './site-content';

const L = (en: string, bn = en) => ({ en, bn });
const imageOk = imageRule('https://api.dhruboacademy.tech');
const contact = {
  kicker: L('Contact'), title: L('Get in touch'), intro: L('Questions?'), location: L('Dhaka'), note: L('We reply fast'), strip: L(''),
  email: 'support@dhruboacademy.com', phone: '+880 1700-000000', whatsapp: true, mapUrl: 'https://maps.google.com/?q=Dhaka',
};
const about = {
  kicker: L('About'), title: L('Built for'), highlight: L('Excellence'), p1: L('Text'), p2: L(''), caption: L(''),
  chips: [L(''), L(''), L('')], stats: [0, 1, 2, 3].map(() => ({ title: L('T'), text: L('x') })), storyUrl: '',
  image: { light: '/art/about-map-light.jpg', dark: '', alt: L('Map') },
};

it('accepts complete content and drops unknown fields', () => {
  const r = checkContent('contact', { ...contact, evil: '<script>', title: { en: ' Hi ', bn: 'হাই', x: 1 } }, { publish: true, imageOk });
  expect(r.errors).toEqual({});
  expect(r.content).not.toHaveProperty('evil');
  expect(r.content.title).toEqual({ en: 'Hi', bn: 'হাই' });
  expect(checkContent('about', about, { publish: true, imageOk }).errors).toEqual({});
});

it('needs English only (Bangla was removed)', () => {
  const d = { ...contact, title: { en: 'Hi', bn: '' }, intro: { en: '', bn: 'x' } };
  expect(checkContent('contact', d, { publish: false, imageOk }).errors).toEqual({ 'intro|en': 'REQUIRED' });
  expect(checkContent('contact', d, { publish: true, imageOk }).errors).toEqual({ 'intro|en': 'REQUIRED' });
});

describe('home carousel', () => {
  const C1 = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  const own = 'https://api.dhruboacademy.tech/api/v1/media/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c/public';
  const courseOk = (id: string) => id === C1;
  const course = { id: 'a', type: 'course', courseId: C1, on: true, img: { light: '', dark: '' }, alt: '', link: { kind: 'course', courseId: C1 } };
  const promo = { id: 'b', type: 'promo', on: true, img: { light: own, dark: '' }, alt: 'Offer', link: { kind: 'url', url: 'https://dhruboacademy.tech/offer' } };
  const check = (raw: unknown, publish = true) => checkContent('home', raw, { publish, imageOk, courseOk });

  it('accepts course and promo slides and drops unknown fields', () => {
    const r = check({ interval: 8, slides: [{ ...course, x: '<script>' }, promo] });
    expect(r.errors).toEqual({});
    expect(r.content).toEqual({ interval: 8, slides: [{ ...course }, promo] });
  });

  it('rejects unknown courses, foreign images, bad links and missing promo parts', () => {
    const r = check({ interval: 99, slides: [{ ...course, courseId: 'x', link: { kind: 'course', courseId: 'x' } }, { ...promo, img: { light: 'https://evil.example/a.jpg', dark: '' }, alt: '', link: { kind: 'url', url: 'javascript:alert(1)' } }, { ...promo, link: { kind: 'page', page: '/admin' } }] });
    expect(r.errors).toEqual({ 'slides.0.courseId': 'COURSE', 'slides.0.link': 'COURSE', 'slides.1.img.light': 'IMAGE', 'slides.1.alt': 'REQUIRED', 'slides.1.link': 'URL', 'slides.2.link': 'INVALID' });
    expect(r.content.interval).toBe(6);
  });

  it('publishing needs 1–6 shown slides; drafts may have none', () => {
    expect(check({ slides: [{ ...course, on: false }] }).errors).toEqual({ slides: 'TOO_FEW' });
    expect(check({ slides: [] }, false).errors).toEqual({});
    expect(check({ slides: Array.from({ length: 7 }, (_, i) => ({ ...course, id: `s${i}` })) }).errors).toEqual({ slides: 'TOO_MANY' });
  });
});

it('rejects bad formats, long text, wrong types and foreign images', () => {
  const r = checkContent('contact', { ...contact, email: 'a@b', phone: '01700', mapUrl: 'javascript:alert(1)', kicker: { en: 'x'.repeat(25), bn: 5 } }, { publish: false, imageOk });
  expect(r.errors).toEqual({ email: 'EMAIL', phone: 'PHONE', mapUrl: 'URL', 'kicker|en': 'TOO_LONG' });
  expect(r.content.kicker).toEqual({ en: 'x'.repeat(25), bn: '' });
  const img = (light: string) => checkContent('about', { ...about, image: { ...about.image, light } }, { publish: false, imageOk }).errors;
  expect(img('https://evil.example/x.jpg')).toEqual({ 'image.light': 'IMAGE' });
  expect(img('https://api.dhruboacademy.tech/api/v1/media/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b/public')).toEqual({});
  expect(img('')).toEqual({ 'image.light': 'IMAGE' });
  expect(checkContent('about', null, { publish: false, imageOk }).errors['title|en']).toBe('REQUIRED');
});
