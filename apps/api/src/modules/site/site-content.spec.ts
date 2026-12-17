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

it('drafts need English; publishing also needs Bangla', () => {
  const d = { ...contact, title: { en: 'Hi', bn: '' }, intro: { en: '', bn: 'x' } };
  expect(checkContent('contact', d, { publish: false, imageOk }).errors).toEqual({ 'intro|en': 'REQUIRED' });
  expect(checkContent('contact', d, { publish: true, imageOk }).errors).toEqual({ 'intro|en': 'REQUIRED', 'title|bn': 'REQUIRED_BN' });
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
