import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureTimezone, getBusinessTimezone } from '../common/time.js';
import { lastTradingDay } from './demo.js';

/**
 * The demo replays a day that is still going into the hours that have really passed. Too early in the morning there are
 * too few of them (and before the shop opens there are none, so the records would land in the future), which is why the
 * demo stops at yesterday until the shop has been open for four hours. The shop is in Addis Ababa, UTC+3 all year.
 */
describe('lastTradingDay', () => {
  let before: string;
  beforeAll(() => {
    before = getBusinessTimezone();
    configureTimezone('Africa/Addis_Ababa');
  });
  afterAll(() => configureTimezone(before));

  const at = (utc: string) => lastTradingDay(new Date(utc));

  it('is yesterday in the small hours and before the shop has been open long enough', () => {
    // 00:30 local on the 12th is still the 11th's trading; 08:05 and 11:59 on the 11th are too early to count the 11th.
    expect(at('2026-12-11T21:30:00Z')).toBe('2026-12-11');
    expect(at('2026-12-11T05:05:00Z')).toBe('2026-12-10');
    expect(at('2026-12-11T08:59:00Z')).toBe('2026-12-10');
  });

  it('is today from noon on, through to midnight', () => {
    expect(at('2026-12-11T09:00:00Z')).toBe('2026-12-11');
    expect(at('2026-12-11T14:00:00Z')).toBe('2026-12-11');
    expect(at('2026-12-11T20:59:00Z')).toBe('2026-12-11');
  });

  it('goes by the shop’s calendar, not UTC: local midnight moves the date but not the answer', () => {
    // 23:59 local on the 11th is 20:59 UTC on the 11th, so the 11th counts. One minute later it is 00:00 local on the 12th
    // (still 21:00 UTC on the 11th): the 12th is too early to count, so the answer stays the 11th.
    expect(at('2026-12-11T20:59:00Z')).toBe('2026-12-11');
    expect(at('2026-12-11T21:00:00Z')).toBe('2026-12-11');
  });

  it('crosses month and year ends', () => {
    expect(at('2027-01-01T03:00:00Z')).toBe('2026-12-31');
    expect(at('2027-03-01T03:00:00Z')).toBe('2027-02-28');
  });

  it('never returns a day after the day it is asked on', () => {
    for (let h = 0; h < 24; h += 1) {
      const moment = new Date(Date.UTC(2026, 11, 11, h, 0, 0));
      const local = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Addis_Ababa',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(moment);
      expect(lastTradingDay(moment) <= local, `hour ${h}`).toBe(true);
    }
  });
});
