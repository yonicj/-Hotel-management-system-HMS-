import { describe, it, expect } from 'vitest';
import { todayInHotelTz, nightsBetween, formatDateOnly } from './date';

describe('Date Utilities (@ehms/utils)', () => {
  it('todayInHotelTz computes calendar date in hotel timezone across UTC day boundaries', () => {
    // 2026-12-13T22:30:00Z is 2026-12-14 01:30 in Africa/Addis_Ababa (UTC+3)
    const lateUtc = new Date('2026-12-13T22:30:00.000Z');
    expect(todayInHotelTz('Africa/Addis_Ababa', lateUtc)).toBe('2026-12-14');
    expect(todayInHotelTz('UTC', lateUtc)).toBe('2026-12-13');
    expect(todayInHotelTz('America/New_York', lateUtc)).toBe('2026-12-13');
  });

  it('nightsBetween calculates exact integer nights between dates', () => {
    expect(nightsBetween('2026-12-10', '2026-12-15')).toBe(5);
    expect(nightsBetween(new Date('2026-12-10T18:00:00Z'), new Date('2026-12-11T04:00:00Z'))).toBe(1);
    expect(nightsBetween('2026-12-15', '2026-12-15')).toBe(0);
    expect(nightsBetween('2026-12-15', '2026-12-12')).toBe(-3);
  });

  it('formatDateOnly returns YYYY-MM-DD cleanly', () => {
    expect(formatDateOnly('2026-12-15T23:59:59.000Z')).toBe('2026-12-15');
    expect(formatDateOnly(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12-01');
  });
});
