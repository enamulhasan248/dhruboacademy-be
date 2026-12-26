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
  /** Label and value; the last one is the total. */
  rows?: [string, string][];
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
  receipt: { name: string; orderNo: string; courseTitle: string; amount: string; paidAt: string; url: string; /** An admin checked and approved it (manual bKash). */ approved?: boolean };
  refund_notice: { name: string; orderNo: string; courseTitle: string; amount: string; accessEnded: boolean; url: string };
  payment_review: { name: string; orderNo: string; status: string; amount: string; url: string };
  payment_rejected: { name: string; orderNo: string; courseTitle: string; amount: string; transactionId: string; reason: string; url: string };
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
      ? { subject: d.approved ? `${BRAND}: পেমেন্ট অনুমোদিত হয়েছে (${d.orderNo})` : `${BRAND}: রসিদ ${d.orderNo}`, greeting: hello.bn, lines: [d.approved ? 'আপনার বিকাশ পেমেন্ট অনুমোদিত হয়েছে। এখন কোর্সটি শুরু করতে পারেন।' : 'আপনার পেমেন্ট সফল হয়েছে। ধন্যবাদ!'], rows: [['অর্ডার', d.orderNo], ['কোর্স', d.courseTitle], ['সময়', d.paidAt], ['পরিমাণ', `৳ ${d.amount}`]], action: { label: 'কোর্স শুরু করুন', url: d.url }, footer: FOOTER.bn }
      : { subject: d.approved ? `${BRAND}: payment approved (${d.orderNo})` : `${BRAND}: receipt ${d.orderNo}`, greeting: hello.en, lines: [d.approved ? 'Your bKash payment has been approved. You can now access the course.' : 'Your payment was successful. Thank you!'], rows: [['Order', d.orderNo], ['Course', d.courseTitle], ['Paid', d.paidAt], ['Amount', `BDT ${d.amount}`]], action: { label: 'Start learning', url: d.url }, footer: FOOTER.en },
  refund_notice: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: রিফান্ড ${d.orderNo}`, greeting: hello.bn, lines: [`৳ ${d.amount} রিফান্ড করা হয়েছে (অর্ডার ${d.orderNo}, ${d.courseTitle})।`, d.accessEnded ? 'এই কোর্সে আপনার অ্যাক্সেস শেষ হয়েছে।' : 'কোর্সে আপনার অ্যাক্সেস চালু থাকবে।', 'ব্যাংক বা মোবাইল ওয়ালেটে টাকা পৌঁছাতে কয়েক দিন লাগতে পারে।'], action: { label: 'অর্ডার দেখুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: refund for ${d.orderNo}`, greeting: hello.en, lines: [`We refunded BDT ${d.amount} for order ${d.orderNo} (${d.courseTitle}).`, d.accessEnded ? 'Your access to this course has ended.' : 'You keep access to the course.', 'It can take a few days to reach your bank or mobile wallet.'], action: { label: 'View order', url: d.url }, footer: FOOTER.en },
  payment_review: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: পেমেন্ট পর্যালোচনা দরকার (${d.orderNo})`, greeting: hello.bn, lines: [`অর্ডার ${d.orderNo}-এর একটি পেমেন্ট (৳ ${d.amount}) এখন ${d.status}। দয়া করে দেখুন।`], action: { label: 'পর্যালোচনা খুলুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: payment needs review (${d.orderNo})`, greeting: hello.en, lines: [`A payment of BDT ${d.amount} for order ${d.orderNo} is ${d.status}. Please review it.`], action: { label: 'Open review queue', url: d.url }, footer: FOOTER.en },
  payment_rejected: (l, d) =>
    l === 'bn'
      ? { subject: `${BRAND}: পেমেন্ট নিশ্চিত করা যায়নি (${d.orderNo})`, greeting: hello.bn, lines: [`${d.courseTitle} কোর্সের জন্য আপনার বিকাশ পেমেন্ট আমরা নিশ্চিত করতে পারিনি।`, `কারণ: ${d.reason}`, 'তথ্য ঠিক করে আবার জমা দিতে পারেন। টাকা আগেই পাঠিয়ে থাকলে আবার পাঠানোর আগে আমাদের জানান।'], rows: [['ট্রানজ্যাকশন আইডি', d.transactionId], ['পরিমাণ', `৳ ${d.amount}`]], action: { label: 'আবার চেষ্টা করুন', url: d.url }, footer: FOOTER.bn }
      : { subject: `${BRAND}: we could not confirm your payment (${d.orderNo})`, greeting: hello.en, lines: [`We could not confirm your bKash payment for ${d.courseTitle}.`, `Reason: ${d.reason}`, 'You can correct the details and send them again. If the money has already left your account, contact us before you pay a second time.'], rows: [['Transaction ID', d.transactionId], ['Amount', `BDT ${d.amount}`]], action: { label: 'Try again', url: d.url }, footer: FOOTER.en },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function renderEmail<K extends TemplateName>(template: K, locale: EmailLocale, data: TemplateData[K]): RenderedEmail {
  const c = TEMPLATES[template](locale, data);
  const name = (data as { name?: string }).name ?? '';
  const rows = c.rows ?? [];
  const text = [c.greeting(name), '', ...c.lines, ...rows.map(([k, v]) => `${k}: ${v}`), ...(c.action ? ['', `${c.action.label}: ${c.action.url}`] : []), '', c.footer].join('\n');
  // The site's colours (web globals.css, site theme). Tables and bgcolor: Outlook ignores padding and colour on divs.
  const font = "font-family:Gabarito,'Noto Sans Bengali',Arial,sans-serif;";
  const table = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
  const row = ([k, v]: [string, string], i: number) => {
    const total = i === rows.length - 1;
    const cell = `padding:12px 14px;${total ? 'font-size:18px;font-weight:700' : 'border-bottom:1px solid #dfe4f0'}`;
    return `<tr${total ? ' bgcolor="#14f2bd"' : ''}><td valign="top" style="${cell}${total ? '' : ';color:#55607d'}">${esc(k)}</td><td align="right" valign="top" style="${cell}">${esc(v)}</td></tr>`;
  };
  const logo = c.action && `<td width="36" style="padding-right:10px"><img src="${esc(new URL('/brand/logo-mark.png', c.action.url).href)}" alt="" width="36" height="36" style="display:block"></td>`;
  const html = `<!doctype html><html lang="${locale}"><body style="margin:0;padding:24px 12px;background:#e9edf7;${font}color:#0b1638">
<table ${table} align="center" style="max-width:560px;margin:0 auto;${font}color:#0b1638;font-size:15px;line-height:1.5">
<tr><td bgcolor="#0b1638" style="padding:24px 32px;border-radius:16px 16px 0 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${logo ?? ''}<td style="${font}font-size:20px;font-weight:700;color:#f6f3ea">${BRAND}</td></tr></table></td></tr>
<tr><td bgcolor="#ffffff" style="padding:28px 32px 32px;border-radius:0 0 16px 16px">
<p style="margin:0 0 14px">${esc(c.greeting(name))}</p>${c.lines.map((l) => `<p style="margin:0 0 14px">${esc(l)}</p>`).join('')}
${rows.length ? `<table ${table} style="margin:22px 0 0;${font}color:#0b1638;font-size:15px;line-height:1.4">${rows.map(row).join('')}</table>` : ''}
${c.action ? `<p style="margin:28px 0"><a href="${esc(c.action.url)}" style="background:#0b1638;color:#f6f3ea;font-weight:700;padding:13px 24px;border-radius:999px;text-decoration:none;display:inline-block">${esc(c.action.label)}</a></p><p style="font-size:12px;color:#55607d;word-break:break-all;margin:0">${esc(c.action.url)}</p>` : ''}
<p style="font-size:12px;color:#55607d;margin:28px 0 0">${esc(c.footer)}</p></td></tr></table></body></html>`;
  return { subject: c.subject, text, html };
}
