import type { IconName } from '@/components/ui';
import type { Localized } from '@/i18n';
import type { CategoryId, Question } from './questions';

// The app's advertisers. The PS Market is a real advertiser (buys and sells PlayStations).
export interface Sponsor {
  id: string;
  name: string;
  tagline: Localized;
  color: string;
  icon: IconName;
  /** Contact numbers shown on full-screen promos. */
  phones?: string[];
}

export const PS_MARKET: Sponsor = {
  id: 'ps-market',
  name: 'The PS Market',
  tagline: { en: 'Buy. Sell. Games. We buy and sell PlayStations.', am: 'ይግዙ። ይሽጡ። ጌሞች። PlayStation እንገዛለን፤ እንሸጣለን።' },
  color: '#B5386A',
  icon: 'game-controller',
  phones: ['0941709229', '0950029922', '0929890727'],
};

export const SPONSORS: Sponsor[] = [PS_MARKET];

export const SPONSOR_BY_ID: Record<string, Sponsor> = Object.fromEntries(SPONSORS.map((s) => [s.id, s]));

export interface SponsoredQuestion extends Question {
  sponsorId: string;
}

export const SPONSORED_QUESTIONS: SponsoredQuestion[] = [
  {
    id: 'sp-psmarket-01',
    sponsorId: 'ps-market',
    category: 'entertainment',
    difficulty: 'easy',
    text: { en: 'Which company makes the PlayStation?', am: 'PlayStationን የሚሠራው የትኛው ኩባንያ ነው?' },
    choices: [
      { en: 'Sony', am: 'ሶኒ' },
      { en: 'Nintendo', am: 'ኔንቴንዶ' },
      { en: 'Microsoft', am: 'ማይክሮሶፍት' },
      { en: 'Sega', am: 'ሴጋ' },
    ],
    fact: { en: 'The first PlayStation went on sale in Japan in 1994.', am: 'የመጀመሪያው PlayStation በ1994 በጃፓን ለገበያ ቀረበ።' },
  },
  {
    id: 'sp-psmarket-02',
    sponsorId: 'ps-market',
    category: 'general',
    difficulty: 'easy',
    text: { en: 'On a game controller, what does the "D" in "D-pad" stand for?', am: 'በጌም መቆጣጠሪያ ላይ ባለው "D-pad" ውስጥ "D" ምንን ያመለክታል?' },
    choices: [
      { en: 'Directional', am: 'Directional (አቅጣጫ)' },
      { en: 'Digital', am: 'Digital (ዲጂታል)' },
      { en: 'Double', am: 'Double (ድርብ)' },
      { en: 'Dual', am: 'Dual (ጥንድ)' },
    ],
    fact: {
      en: 'The cross-shaped directional pad moves characters and menus up, down, left and right.',
      am: 'የመስቀል ቅርጽ ያለው የአቅጣጫ ቁልፍ ገጸ-ባሕሪያትንና ምናሌዎችን ወደ ላይ፣ ታች፣ ግራና ቀኝ ያንቀሳቅሳል።',
    },
  },
  {
    id: 'sp-psmarket-03',
    sponsorId: 'ps-market',
    category: 'football',
    difficulty: 'easy',
    text: { en: 'Which football video game series used to be called FIFA?', am: 'ቀደም ሲል FIFA ይባል የነበረው የእግር ኳስ ቪዲዮ ጌም ተከታታይ የትኛው ነው?' },
    choices: [
      { en: 'EA Sports FC', am: 'EA Sports FC' },
      { en: 'eFootball', am: 'eFootball' },
      { en: 'Football Manager', am: 'Football Manager' },
      { en: 'Rocket League', am: 'Rocket League' },
    ],
    fact: {
      en: 'EA and FIFA ended their partnership in 2023, so the series was renamed EA Sports FC.',
      am: 'EA እና FIFA ስምምነታቸውን በ2023 ስላቋረጡ ተከታታዩ EA Sports FC ተብሎ ተሰየመ።',
    },
  },
];

/** The "presented by" categories. One is live each month. */
const CATEGORY_SPONSORS: { category: CategoryId; sponsorId: string }[] = [
  { category: 'football', sponsorId: 'ps-market' },
  { category: 'science', sponsorId: 'ps-market' },
  { category: 'movies', sponsorId: 'ps-market' },
];

/** This month's sponsored category: "Football, presented by The PS Market". */
export function sponsoredCategory(day: string): { category: CategoryId; sponsor: Sponsor } {
  const [y, m] = day.split('-').map(Number);
  const pair = CATEGORY_SPONSORS[(y * 12 + (m - 1)) % CATEGORY_SPONSORS.length];
  return { category: pair.category, sponsor: SPONSOR_BY_ID[pair.sponsorId] };
}

/** The brand behind the once-a-day free life ("This refill is brought to you by..."). */
export function refillSponsor(): Sponsor {
  return PS_MARKET;
}
