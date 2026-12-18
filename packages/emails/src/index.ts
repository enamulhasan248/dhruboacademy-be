// Transactional email templates, en + bn (X-07, X-10). Brief W1-31 / W2-22 / W3-27.
// Plain TypeScript (no React Email, D-042): each template returns subject, text and minimal inline-styled HTML.
export type EmailLocale = 'en' | 'bn';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

interface Copy {
  subject: string;
  greeting: (name: string) => string;
  lines: string[];
  action?: { label: string; url: string };
  footer: string;
}

const BRAND = 'Dhrubo Academy';
const FOOTER = {
  en: `You received this email because of your ${BRAND} account. If this wasn't you, you can ignore it.`,
  bn: `আপনার ${BRAND} অ্যাকাউন্টের কারণে এই ইমেইলটি পাঠানো হয়েছে। এটি আপনি না হলে উপেক্ষা করুন।`,
};
const hello = { en: (n: string) => `Hello ${n},`, bn: (n: string) => `প্রিয় ${n},` };

export interface TemplateData {
  verify_email: { name: string; url: string };
  password_reset: { name: string; url: string };
  teacher_welcome: { name: string; loginUrl: string; expiresInHours: number };
  admin_welcome: { name: string; loginUrl: string; expiresInHours: number };
  receipt: { name: string; orderNo: string; courseTitle: string; amount: string; paidAt: string; url: string };
  refund_notice: { name: string; orderNo: string; courseTitle: string; amount: string; accessEnded: boolean; url: string };
  payment_review: { name: string; orderNo: string; status: string; amount: string; url: string };
}
export type TemplateName = keyof TemplateData;

const TEMPLATES: { [K in TemplateName]: (l: EmailLocale, d: TemplateData[K]) => Copy } = {
  verify_email: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: আপনার ইমেইল যাচাই করুন`, greeting: hello.bn, lines: ['কোর্স কেনার আগে আপনার ইমেইল ঠিকানা যাচাই করুন। লিংকটি ২৪ ঘণ্টা কাজ করবে।'], action: { label: 'ইমেইল যাচাই করুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: verify your email`, greeting: hello.en, lines: ['Please confirm your email address before buying a course. The link works for 24 hours.'], action: { label: 'Verify email', url: d.url }, footer: FOOTER.en },
  password_reset: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: পাসওয়ার্ড রিসেট`, greeting: hello.bn, lines: ['নতুন পাসওয়ার্ড দিতে নিচের লিংকে যান। লিংকটি ১ ঘণ্টা কাজ করবে এবং একবারই ব্যবহার করা যাবে।'], action: { label: 'পাসওয়ার্ড রিসেট করুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: reset your password`, greeting: hello.en, lines: ['Use the link below to choose a new password. It works for 1 hour and only once.'], action: { label: 'Reset password', url: d.url }, footer: FOOTER.en },
  teacher_welcome: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}-এ শিক্ষক হিসেবে স্বাগতম`, greeting: hello.bn, lines: ['আপনার জন্য একটি শিক্ষক অ্যাকাউন্ট তৈরি করা হয়েছে। অ্যাডমিন আপনাকে অস্থায়ী পাসওয়ার্ড দেবেন।', `প্রথমবার লগইন করে পাসওয়ার্ড বদলান। অস্থায়ী পাসওয়ার্ড ${d.expiresInHours} ঘণ্টা পর কাজ করবে না।`], action: { label: 'লগইন করুন', url: d.loginUrl }, footer: FOOTER.bn }
      : { subject: `Welcome to ${BRAND} as a teacher`, greeting: hello.en, lines: ['A teacher account has been created for you. Your administrator will give you a temporary password.', `Sign in and change it at first login. The temporary password stops working after ${d.expiresInHours} hours.`], action: { label: 'Sign in', url: d.loginUrl }, footer: FOOTER.en },
  // English only: Bangla was removed before admin accounts existed (W3-35).
  admin_welcome: (_l, d) => ({
    subject: `Welcome to ${BRAND} as an admin`,
    greeting: hello.en,
    lines: [
      `An admin account has been created for you on ${BRAND}. The Super Admin will give you a temporary password.`,
      `Sign in and change it at first login. The temporary password stops working after ${d.expiresInHours} hours.`,
      'You will see the admin menus the Super Admin has given you.',
    ],
    action: { label: 'Sign in', url: d.loginUrl },
    footer: FOOTER.en,
  }),
  receipt: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: রসিদ ${d.orderNo}`, greeting: hello.bn, lines: [`আপনার পেমেন্ট সফল হয়েছে। ধন্যবাদ!`, `অর্ডার: ${d.orderNo}`, `কোর্স: ${d.courseTitle}`, `পরিমাণ: ৳ ${d.amount}`, `সময়: ${d.paidAt}`], action: { label: 'কোর্স শুরু করুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: receipt ${d.orderNo}`, greeting: hello.en, lines: ['Your payment was successful. Thank you!', `Order: ${d.orderNo}`, `Course: ${d.courseTitle}`, `Amount: BDT ${d.amount}`, `Paid: ${d.paidAt}`], action: { label: 'Start learning', url: d.url }, footer: FOOTER.en },
  refund_notice: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: রিফান্ড ${d.orderNo}`, greeting: hello.bn, lines: [`৳ ${d.amount} রিফান্ড করা হয়েছে (অর্ডার ${d.orderNo}, ${d.courseTitle})।`, d.accessEnded ? 'এই কোর্সে আপনার অ্যাক্সেস শেষ হয়েছে।' : 'কোর্সে আপনার অ্যাক্সেস চালু থাকবে।', 'ব্যাংক বা মোবাইল ওয়ালেটে টাকা পৌঁছাতে কয়েক দিন লাগতে পারে।'], action: { label: 'অর্ডার দেখুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: refund for ${d.orderNo}`, greeting: hello.en, lines: [`We refunded BDT ${d.amount} for order ${d.orderNo} (${d.courseTitle}).`, d.accessEnded ? 'Your access to this course has ended.' : 'You keep access to the course.', 'It can take a few days to reach your bank or mobile wallet.'], action: { label: 'View order', url: d.url }, footer: FOOTER.en },
  payment_review: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: পেমেন্ট পর্যালোচনা দরকার (${d.orderNo})`, greeting: hello.bn, lines: [`অর্ডার ${d.orderNo}-এর একটি পেমেন্ট (৳ ${d.amount}) এখন ${d.status}। দয়া করে দেখুন।`], action: { label: 'পর্যালোচনা খুলুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: payment needs review (${d.orderNo})`, greeting: hello.en, lines: [`A payment of BDT ${d.amount} for order ${d.orderNo} is ${d.status}. Please review it.`], action: { label: 'Open review queue', url: d.url }, footer: FOOTER.en },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function renderEmail<K extends TemplateName>(template: K, locale: EmailLocale, data: TemplateData[K]): RenderedEmail {
  const c = TEMPLATES[template](locale, data);
  const name = (data as { name?: string }).name ?? '';
  const text = [c.greeting(name), '', ...c.lines, ...(c.action ? ['', `${c.action.label}: ${c.action.url}`] : []), '', c.footer].join('\n');
  const font = "font-family:Archivo,'Noto Sans Bengali',Arial,sans-serif;";
  const html = `<!doctype html><html lang="${locale}"><body style="margin:0;padding:24px;background:#f6f4ef;${font}color:#111">
<div style="max-width:560px;margin:0 auto;background:#fff;padding:32px;border-top:4px solid #f35252">
<p style="font-size:20px;font-weight:700;margin:0 0 24px">${BRAND}</p>
<p>${esc(c.greeting(name))}</p>${c.lines.map((l) => `<p>${esc(l)}</p>`).join('')}
${c.action ? `<p style="margin:28px 0"><a href="${esc(c.action.url)}" style="background:#111;color:#fff;padding:12px 20px;text-decoration:none;display:inline-block">${esc(c.action.label)}</a></p><p style="font-size:12px;color:#555;word-break:break-all">${esc(c.action.url)}</p>` : ''}
<p style="font-size:12px;color:#555;margin-top:32px">${esc(c.footer)}</p></div></body></html>`;
  return { subject: c.subject, text, html };
}
