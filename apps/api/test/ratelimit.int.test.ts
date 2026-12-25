import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { codeFor, stepAt } from '../src/auth/totp.js';
import { OutboxDispatcher } from '../src/notifications/outbox.dispatcher.js';
import { fromBase32, makeStaff, PASSWORD, startContext, type TestContext } from './helpers.js';

// Rate limiting is off under tests unless asked for; this file asks, and runs in its own process.
process.env['RATE_LIMIT'] = 'on';

describe('sign-in lockout', () => {
  // A new application for each test: the limit per address is counted from zero again.
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await startContext();
  });
  afterEach(async () => {
    await ctx.close();
  });

  const login = (email: string, password: string) =>
    ctx.http().post('/api/v1/auth/login').send({ email, password });

  it('locks an account after five failures, even for the right password, and says for how long', async () => {
    const user = await makeStaff(ctx, 'cashier');
    for (let i = 0; i < 5; i += 1) {
      expect((await login(user.email, 'not the right password')).status).toBe(401);
    }
    const locked = await login(user.email, PASSWORD);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    expect(locked.body).toMatchObject({ code: 'rate-limited', status: 429 });
    // Another account, even an unknown one, is not affected by that lock.
    expect((await login('someone-else@example.test', 'whatever it is')).status).toBe(401);
  });

  it('puts the lock on record with where it came from, and tells the owner once', async () => {
    // What the test before this one left waiting.
    await ctx.app.get(OutboxDispatcher).tick();
    const owner = await makeStaff(ctx, 'owner');
    const user = await makeStaff(ctx, 'cashier');
    for (let i = 0; i < 6; i += 1) await login(user.email, 'not the right password');
    const { rows } = await ctx.pool.query(
      `select action, count(*)::int as n, count(address)::int as addressed
         from audit_log where entity_id = $1 and actor = 'anonymous' group by action order by action`,
      [user.id],
    );
    expect(rows).toEqual([
      { action: 'auth.locked-out', n: 1, addressed: 1 },
      { action: 'auth.sign-in-failed', n: 5, addressed: 5 },
    ]);
    await ctx.app.get(OutboxDispatcher).tick();
    const inbox = async (who: { auth: { Authorization: string } }) =>
      (await ctx.http().get('/api/v1/notifications').set(who.auth)).body.items;
    const told = await inbox(owner);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ kind: 'ACCOUNT_LOCKED', link: '/staff' });
    expect(told[0].body).toMatch(/the last time from .*127\.0\.0\.1/);
    expect(await inbox(user)).toEqual([]);
  });

  it('counts wrong one-time codes too, and the right password in between does not start again', async () => {
    const user = await makeStaff(ctx, 'owner');
    const send = (path: string, body: object) =>
      ctx.http().post(`/api/v1${path}`).set(user.auth).send(body);
    const { secret } = (await send('/me/second-factor/start', { password: PASSWORD })).body;
    const shown = codeFor(fromBase32(secret), stepAt(new Date()));
    expect((await send('/me/second-factor/confirm', { code: shown })).status).toBe(200);
    // The code that was just used stands for a wrong one: it is as good as any other.
    const guess = async () => {
      const { challenge } = (await login(user.email, PASSWORD)).body;
      return (await send('/auth/second-factor', { challenge, code: shown })).status;
    };
    expect([await guess(), await guess(), await guess()]).toEqual([401, 401, 401]);
    const { challenge } = (await login(user.email, PASSWORD)).body;
    const statuses = [];
    for (let i = 0; i < 2; i += 1) {
      statuses.push((await send('/auth/second-factor', { challenge, code: shown })).status);
    }
    expect(statuses).toEqual([401, 401]);
    // Six of one address's ten a minute are left for this: locked, not merely slowed.
    await ctx.close();
    ctx = await startContext();
    expect((await send('/auth/second-factor', { challenge, code: shown })).status).toBe(429);
    expect((await login(user.email, PASSWORD)).status).toBe(429);
  });

  it('counts guesses at the current password on the change-password form too', async () => {
    const user = await makeStaff(ctx, 'cashier');
    const change = (currentPassword: string) =>
      ctx
        .http()
        .post('/api/v1/me/password')
        .set(user.auth)
        .send({ currentPassword, newPassword: 'a brand new passphrase' });
    for (let i = 0; i < 5; i += 1) expect((await change('not it at all!!')).status).toBe(422);
    expect((await change(PASSWORD)).status).toBe(429);
    expect((await login(user.email, PASSWORD)).status).toBe(429);
  });
});

describe('per-address limit', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await startContext();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('slows sign-in attempts from one address and leaves everything else alone', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const r = await ctx
        .http()
        .post('/api/v1/auth/login')
        .send({ email: `nobody-${i}@example.test`, password: 'whatever it is' });
      statuses.push(r.status);
      if (r.status === 429) {
        expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
        expect(r.headers['ratelimit-limit']).toBe('10');
        expect(r.body.code).toBe('rate-limited');
      }
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    expect((await ctx.http().get('/health/live')).status).toBe(200);
    expect((await ctx.http().get('/health/ready')).status).toBe(200);
  });
});
