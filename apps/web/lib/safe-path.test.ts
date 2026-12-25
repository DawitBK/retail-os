import { describe, expect, it } from 'vitest';
import { apiPath, safeNext } from './safe-path';

describe('safeNext', () => {
  it('keeps a page of this app', () => {
    for (const next of ['/', '/till', '/sales?from=2026-01-01&q=a//b', '/products/1#stock']) {
      expect(safeNext(next)).toBe(next);
    }
  });

  it('never leads to another site', () => {
    const attacks = [
      '//evil.test',
      '/\\evil.test',
      '\\\\evil.test',
      '/\t/evil.test',
      '/\n/evil.test',
      'https://evil.test',
      'javascript:alert(1)',
      '',
      undefined,
      null,
      ['/till'],
    ];
    for (const next of attacks) {
      expect(new URL(safeNext(next), 'https://shop.test').origin).toBe('https://shop.test');
      expect(safeNext(next)).toBe('/');
    }
  });
});

describe('apiPath', () => {
  it('passes ordinary paths and refuses one that climbs out', () => {
    expect(apiPath(['sales', '0198c0de', 'void'])).toBe('sales/0198c0de/void');
    expect(apiPath(['products', 'a/../b?c'])).toBe('products/a%2F..%2Fb%3Fc');
    for (const bad of [
      ['..', 'openapi.json'],
      ['sales', '.'],
      ['sales', ''],
    ]) {
      expect(apiPath(bad)).toBeNull();
    }
  });
});
