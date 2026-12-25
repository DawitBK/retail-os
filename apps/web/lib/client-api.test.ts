import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call } from './client-api';

const TAXI = { amountMinor: 15_000 };
let keys: (string | undefined)[];
const answers: (() => Promise<Response>)[] = [];

beforeEach(() => {
  keys = [];
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    keys.push((init.headers as Record<string, string>)['idempotency-key']);
    return answers.shift()!();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const lost = async () => Promise.reject(new TypeError('Failed to fetch'));
const status = (code: number) => async () => Response.json({}, { status: code });

describe('a request whose answer was lost', () => {
  it('goes out again under the key it had, until there is an answer', async () => {
    answers.push(lost, status(504), status(201), status(201));
    const first = await call('POST', '/expenses', TAXI);
    expect(first).toMatchObject({ ok: false, status: 0 });
    expect(first.message).toMatch(/Send exactly the same again/);
    expect((await call('POST', '/expenses', TAXI)).ok).toBe(false);
    expect((await call('POST', '/expenses', TAXI)).ok).toBe(true);
    // Answered now: the next one is a second taxi.
    await call('POST', '/expenses', TAXI);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
  });

  it('is another request when anything in it changed, or much later', async () => {
    answers.push(lost, lost, lost, status(201));
    await call('POST', '/expenses', TAXI);
    await call('POST', '/expenses', { amountMinor: 16_000 });
    await call('POST', '/purchases', TAXI);
    vi.advanceTimersByTime(11 * 60_000);
    await call('POST', '/expenses', TAXI);
    expect(new Set(keys).size).toBe(4);
  });

  it('gets a new key after a refusal', async () => {
    answers.push(status(422), status(201));
    await call('POST', '/sales', TAXI);
    await call('POST', '/sales', TAXI);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('keeps nothing of a form with a password', async () => {
    answers.push(lost, status(204));
    const r = await call('POST', '/me/password', { currentPassword: 'x' });
    expect(r.message).not.toMatch(/recorded/);
    await call('POST', '/me/password', { currentPassword: 'x' });
    expect(keys).toEqual([undefined, undefined]);
  });

  it('needs no key when it only reads, or changes one version of a record', async () => {
    answers.push(status(200), status(200));
    await call('GET', '/expenses');
    await call('PATCH', '/products/1', { version: 1 });
    expect(keys).toEqual([undefined, undefined]);
  });
});
