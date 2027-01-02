import { describe, expect, it } from 'vitest';
import { scriptWarning } from './script';

describe('scriptWarning', () => {
  it('flags text in the other language’s box', () => {
    expect(scriptWarning('en', 'ጤፍ')).toMatch(/Amharic letters/);
    expect(scriptWarning('am', 'Teff')).toMatch(/no Amharic letters/);
  });

  it('says nothing about the right script, mixed Amharic, numbers or an empty box', () => {
    for (const [lang, value] of [['en', 'Teff'], ['am', 'ጤፍ'], ['am', 'PlayStationን ሠራ'], ['am', '1994'], ['en', '1994'], ['am', ''], ['en', '']] as const) {
      expect(scriptWarning(lang, value)).toBeNull();
    }
  });
});
