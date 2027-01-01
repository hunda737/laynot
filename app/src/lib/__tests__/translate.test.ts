import { translate } from '@/i18n';

// `@/i18n` reads the saved language through the store, which needs the phone's storage.
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

it('uses the singular wording for a count of one', () => {
  expect(translate('en', 'review.count', { n: 1 })).toBe('1 question to review');
  expect(translate('en', 'review.count', { n: 2 })).toBe('2 questions to review');
  expect(translate('am', 'review.count', { n: 1 })).toBe('1 የሚከለስ ጥያቄ');
});
