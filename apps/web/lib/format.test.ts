import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatDate,
  formatDateTime,
  formatMoneyCompact,
  label,
  parseMoney,
  stockChange,
  toInput,
  today,
} from './format';

describe('a stock movement', () => {
  it('has the sign of what it did to the stock', () => {
    expect(stockChange({ stockBefore: 10, stockAfter: 7 })).toBe('-3');
    expect(stockChange({ stockBefore: 7, stockAfter: 12 })).toBe('+5');
    expect(stockChange({ stockBefore: 7, stockAfter: 7 })).toBe('0');
  });
});

describe('money input', () => {
  it('parses plain amounts into minor units', () => {
    expect(parseMoney('12')).toBe(1200);
    expect(parseMoney('12.5')).toBe(1250);
    expect(parseMoney('1,234.05')).toBe(123405);
    expect(parseMoney('0.07')).toBe(7);
  });

  it('rejects anything that is not a non-negative amount with at most two decimals', () => {
    for (const bad of ['', '-1', '1.234', 'abc', '1e3', '.5', '1.']) {
      expect(parseMoney(bad)).toBeNull();
    }
  });

  it('round-trips through the editable form', () => {
    for (const minor of [0, 1, 99, 100, 123456]) {
      expect(parseMoney(toInput(minor))).toBe(minor);
    }
  });

  it('labels enum values', () => {
    expect(label('BANK_TRANSFER')).toBe('Bank transfer');
  });
});

describe('axis money', () => {
  it('shortens large amounts for chart axes', () => {
    expect(formatMoneyCompact(0)).toBe('0');
    expect(formatMoneyCompact(50_000_000)).toBe('500K');
    expect(formatMoneyCompact(-250_000_000)).toBe('-2.5M');
  });
});

describe('the time in the shop', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('is what pages show, whatever the clock of the server is set to', () => {
    expect(formatDateTime('2026-12-25T06:36:00.000Z')).toBe('25 Dec 2026, 09:36');
    expect(formatDate('2026-12-25T22:30:00.000Z')).toBe('26 Dec 2026');
    vi.stubEnv('BUSINESS_TIMEZONE', 'America/New_York');
    expect(formatDateTime('2026-12-25T02:00:00.000Z')).toBe('24 Dec 2026, 21:00');
    expect(formatDate('2026-12-25')).toBe('25 Dec 2026');
  });

  it('decides which day it is', () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T22:00:00.000Z') });
    expect(today()).toBe('2027-01-01');
  });
});
