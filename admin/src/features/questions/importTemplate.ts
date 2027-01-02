// The CSV layout the server accepts (backend/internal/question/import.go, ImportColumns).
// Column order doesn't matter to the server and header names are case-insensitive, but the
// template always uses this order.

export const IMPORT_COLUMNS = [
  'category',
  'difficulty',
  'daily',
  'text_en',
  'text_am',
  'correct_en',
  'correct_am',
  'wrong1_en',
  'wrong1_am',
  'wrong2_en',
  'wrong2_am',
  'wrong3_en',
  'wrong3_am',
  'fact_en',
  'fact_am',
  'tags',
  'group_id',
  'expires_at',
  'picture',
] as const;

/** Columns a file may leave out; the server fills in nothing, no tags, no group and no expiry. */
export const OPTIONAL_COLUMNS = ['daily', 'tags', 'group_id', 'expires_at', 'picture'] as const;

export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 500;

const EXAMPLE: Record<(typeof IMPORT_COLUMNS)[number], string> = {
  category: 'general',
  difficulty: 'easy',
  daily: 'no',
  text_en: 'What is the capital city of Ethiopia?',
  text_am: 'የኢትዮጵያ ዋና ከተማ ማን ናት?',
  correct_en: 'Addis Ababa',
  correct_am: 'አዲስ አበባ',
  wrong1_en: 'Dire Dawa',
  wrong1_am: 'ድሬዳዋ',
  wrong2_en: 'Hawassa',
  wrong2_am: 'ሀዋሳ',
  wrong3_en: 'Bahir Dar',
  wrong3_am: 'ባሕር ዳር',
  fact_en: 'Addis Ababa is the capital of Ethiopia.',
  fact_am: 'አዲስ አበባ የኢትዮጵያ ዋና ከተማ ናት።',
  tags: 'cities|ethiopia', // separated by | or ; because commas belong to the CSV
  group_id: '',
  expires_at: '', // a date like 2026-12-31, or empty for never
  picture: '', // a country code such as et for that flag, a picture's web link, or empty
};

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

/** Quote a field when it holds a comma, quote or line break. */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/**
 * The downloadable template: a header and one example row. It starts with a byte order mark so
 * Excel opens it as UTF-8 and keeps the Amharic text readable; the server ignores the mark.
 */
export function templateCsv(): string {
  const header = IMPORT_COLUMNS.join(',');
  const example = IMPORT_COLUMNS.map((c) => csvField(EXAMPLE[c])).join(',');
  return `${BYTE_ORDER_MARK}${header}\r\n${example}\r\n`;
}

export function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([templateCsv()], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'laynot-questions-template.csv';
  a.click();
  URL.revokeObjectURL(url);
}
