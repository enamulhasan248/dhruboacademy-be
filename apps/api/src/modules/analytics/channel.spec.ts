import { channelOf } from './channel';

describe('channelOf', () => {
  it.each([
    [{ utmSource: 'Facebook' }, 'FACEBOOK'],
    [{ utmSource: 'ig' }, 'INSTAGRAM'],
    [{ utmSource: 'google', utmMedium: 'cpc' }, 'GOOGLE_ADS'],
    [{ gclid: 'x' }, 'GOOGLE_ADS'],
    [{ utmSource: 'google', utmMedium: 'organic' }, 'ORGANIC_SEARCH'],
    [{ utmSource: 'partner-blog' }, 'OTHER'],
    [{ fbclid: 'x' }, 'FACEBOOK'],
    [{ ttclid: 'x' }, 'TIKTOK'],
    [{ referrer: 'https://www.google.com.bd/' }, 'ORGANIC_SEARCH'],
    [{ referrer: 'https://l.facebook.com/l.php' }, 'FACEBOOK'],
    [{ referrer: 'https://m.youtube.com/watch' }, 'YOUTUBE'],
    [{ referrer: 'https://someblog.example/post' }, 'REFERRAL'],
    [{ referrer: 'https://shikhi.example/bn' }, 'DIRECT'],
    [{ referrer: 'not a url' }, 'DIRECT'],
    [{}, 'DIRECT'],
  ])('%j → %s', (signals, want) => expect(channelOf(signals, 'shikhi.example')).toBe(want));
});
