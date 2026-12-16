// utm_source / click ids / referrer → MarketingChannel (DB enum). Untagged visits are DIRECT (W3-18).
export type MarketingChannel =
  | 'DIRECT' | 'ORGANIC_SEARCH' | 'FACEBOOK' | 'INSTAGRAM' | 'YOUTUBE' | 'TIKTOK' | 'LINKEDIN' | 'GOOGLE_ADS' | 'EMAIL' | 'REFERRAL' | 'OTHER';

const SOURCE: [RegExp, MarketingChannel][] = [
  [/^(facebook|fb|meta|messenger)$/, 'FACEBOOK'],
  [/^(instagram|ig)$/, 'INSTAGRAM'],
  [/^(youtube|yt)$/, 'YOUTUBE'],
  [/^(tiktok|tt)$/, 'TIKTOK'],
  [/^(linkedin|li)$/, 'LINKEDIN'],
  [/^(email|newsletter|mail)$/, 'EMAIL'],
];
const REFERRER: [RegExp, MarketingChannel][] = [
  [/(^|\.)(google|bing|duckduckgo|yahoo|yandex|baidu)\./, 'ORGANIC_SEARCH'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, 'FACEBOOK'],
  [/(^|\.)instagram\.com$/, 'INSTAGRAM'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'YOUTUBE'],
  [/(^|\.)tiktok\.com$/, 'TIKTOK'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'LINKEDIN'],
];

export interface TouchSignals {
  utmSource?: string | null;
  utmMedium?: string | null;
  fbclid?: string | null;
  gclid?: string | null;
  ttclid?: string | null;
  referrer?: string | null;
}

export function channelOf(t: TouchSignals, ownHost?: string): MarketingChannel {
  const source = t.utmSource?.trim().toLowerCase();
  const medium = t.utmMedium?.trim().toLowerCase() ?? '';
  if (t.gclid || (source === 'google' && /^(cpc|ppc|paid|ads?)$/.test(medium))) return 'GOOGLE_ADS';
  if (source) {
    if (source === 'google' || source === 'bing') return 'ORGANIC_SEARCH';
    return SOURCE.find(([re]) => re.test(source))?.[1] ?? 'OTHER';
  }
  if (t.fbclid) return 'FACEBOOK';
  if (t.ttclid) return 'TIKTOK';
  let host = '';
  try {
    host = t.referrer ? new URL(t.referrer).hostname.toLowerCase() : '';
  } catch {
    return 'DIRECT';
  }
  if (!host || host === ownHost) return 'DIRECT';
  return REFERRER.find(([re]) => re.test(host))?.[1] ?? 'REFERRAL';
}
