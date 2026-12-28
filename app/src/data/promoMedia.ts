import type { ImageSourcePropType } from 'react-native';

/**
 * The banner creative for each sponsor: a video (autoplays, muted, loops) or a photo
 * (just placed in the frame). The creative carries the full message, so banners add no
 * title or subtitle of their own. `ratio` is width / height and keeps the frame in the
 * creative's shape. `poster` is a still from the video, shown until it plays and when a phone
 * refuses to autoplay (Low Power Mode on iPhone).
 */
export type PromoMediaDef =
  | { kind: 'video'; source: number; poster: ImageSourcePropType; ratio: number }
  | { kind: 'image'; source: ImageSourcePropType; ratio: number };

// The video is 1080×200. It's an H.264 MP4 re-encode of PCMarketPromo.webm, because
// iOS (and Telegram's iOS WebView) doesn't reliably play VP9 WebM.
export const PROMO_MEDIA: Record<string, PromoMediaDef> = {
  'ps-market': {
    kind: 'video',
    source: require('../../assets/promo/PSMarketPromo.mp4'),
    poster: require('../../assets/promo/PSMarketPromo.jpg'),
    ratio: 1080 / 200,
  },
};

/** Fallback when a sponsor has no media entry. Never used with the current sponsors. */
export const DEFAULT_RATIO = 1080 / 200;
