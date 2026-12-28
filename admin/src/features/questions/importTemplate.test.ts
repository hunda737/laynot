import { describe, expect, it } from 'vitest';
import { IMPORT_COLUMNS, OPTIONAL_COLUMNS, csvField, templateCsv } from './importTemplate';

describe('import template', () => {
  it('has the columns the server expects, in order, behind a byte order mark', () => {
    const csv = templateCsv();
    expect(csv.startsWith('﻿')).toBe(true);
    const [header, example] = csv.slice(1).split('\r\n');
    expect(header).toBe(
      'category,difficulty,daily,text_en,text_am,correct_en,correct_am,wrong1_en,wrong1_am,wrong2_en,wrong2_am,wrong3_en,wrong3_am,fact_en,fact_am,tags,group_id,expires_at,picture',
    );
    expect(header.split(',')).toEqual([...IMPORT_COLUMNS]);
    // The example has one cell per column (none of its text needs quoting).
    expect(example.split(',')).toHaveLength(IMPORT_COLUMNS.length);
  });

  it('marks the game columns as optional, matching the server', () => {
    // daily, tags, group_id and expires_at may be left out of a file; everything else is required.
    expect([...OPTIONAL_COLUMNS]).toEqual(['daily', 'tags', 'group_id', 'expires_at', 'picture']);
    for (const c of OPTIONAL_COLUMNS) expect(IMPORT_COLUMNS).toContain(c);
  });

  it('quotes fields that hold commas, quotes or line breaks', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a, b')).toBe('"a, b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
  });
});
