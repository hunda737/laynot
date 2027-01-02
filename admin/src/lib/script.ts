const ETHIOPIC = /\p{Script=Ethiopic}/u;
const LATIN = /\p{Script=Latin}/u;

/**
 * Why a value looks like it went into the other language's box, or null. Only a warning: a brand or a name
 * can rightly stay in Latin letters in Amharic. Numbers and symbols belong to neither.
 */
export function scriptWarning(lang: 'en' | 'am', value: string): string | null {
  if (lang === 'en') return ETHIOPIC.test(value) ? 'This is the English box, but it has Amharic letters.' : null;
  if (!LATIN.test(value) || ETHIOPIC.test(value)) return null;
  return 'This is the Amharic box, but it has no Amharic letters. Fine for a name written in Latin letters.';
}
