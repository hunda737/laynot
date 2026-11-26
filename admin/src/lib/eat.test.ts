import { describe, expect, it } from 'vitest';
import { addDays, isValidDay, todayEAT } from './eat';
import { formatDate, formatDateFull, userLabel } from './format';

describe('todayEAT', () => {
  it('uses the Addis Ababa calendar day (UTC+3), which rolls over at 21:00 UTC', () => {
    expect(todayEAT(new Date('2026-11-26T20:59:59Z'))).toBe('2026-11-26');
    expect(todayEAT(new Date('2026-11-26T21:00:00Z'))).toBe('2026-11-27');
    expect(todayEAT(new Date('2026-11-27T00:30:00Z'))).toBe('2026-11-27');
  });

  it('handles the turn of the year', () => {
    expect(todayEAT(new Date('2026-12-31T21:00:00Z'))).toBe('2027-01-01');
  });
});

describe('addDays', () => {
  it('moves across month and year ends', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29'); // leap year
  });
});

describe('isValidDay', () => {
  it('accepts real dates only', () => {
    expect(isValidDay('2026-11-26')).toBe(true);
    expect(isValidDay('2026-02-30')).toBe(false);
    expect(isValidDay('2026-1-5')).toBe(false);
    expect(isValidDay('tomorrow')).toBe(false);
    expect(isValidDay('')).toBe(false);
  });
});

describe('format', () => {
  it('shows dates in Addis Ababa time', () => {
    // 21:30 UTC is 00:30 the next day in Addis Ababa.
    expect(formatDate('2026-11-26T21:30:00Z')).toBe('27 Nov 2026, 00:30');
    expect(formatDateFull('2026-11-26T21:30:00Z')).toMatch(/27 November 2026/);
  });

  it('shows a dash for a missing or invalid date', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate('not a date')).toBe('—');
  });

  it('labels users by id, because the API gives nothing else', () => {
    expect(userLabel(42)).toBe('User #42');
    expect(userLabel(null)).toBe('—');
  });
});
