/**
 * Set by `deploy/build.sh` for the build players get: Live only, with no demo controls and no reward ads.
 * Off in local development, where Settings can still switch between Demo and Live.
 */
export const RELEASE = process.env.EXPO_PUBLIC_RELEASE === '1';
