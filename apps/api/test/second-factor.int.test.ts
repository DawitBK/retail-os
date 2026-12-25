import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { codeFor, stepAt } from '../src/auth/totp.js';
import { useClock } from '../src/common/time.js';
import {
  fromBase32,
  makeStaff,
  PASSWORD,
  signIn,
  startContext,
  type Session,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
let later = 0;
let restore: () => void;
const nowMs = () => Date.now() + later;
/** Every code works once, so a test that needs another one lets half a minute go by. */
const wait = (steps = 1) => (later += steps * 30_000);

beforeAll(async () => {
  ctx = await startContext();
});
afterAll(() => ctx.close());
beforeEach(() => {
  later = 0;
  restore = useClock(() => new Date(nowMs()));
});
afterEach(() => restore());

/** What the app on the phone would show now. */
const appCode = (secret: string) => codeFor(fromBase32(secret), stepAt(new Date(nowMs())));

const post = (path: string, body: object, who?: Session, on = ctx) =>
  on
    .http()
    .post(`/api/v1${path}`)
    .set(who?.auth ?? {})
    .send(body);

async function turnOn(who: Session, on = ctx) {
  const started = await post('/me/second-factor/start', { password: PASSWORD }, who, on);
  expect(started.status).toBe(200);
  const secret = started.body.secret as string;
  const confirmed = await post('/me/second-factor/confirm', { code: appCode(secret) }, who, on);
  expect(confirmed.status).toBe(200);
  wait();
  return { secret, recovery: confirmed.body.recoveryCodes as string[] };
}

const password = (who: Session) => post('/auth/login', { email: who.email, password: PASSWORD });
const challengeFor = async (who: Session) => (await password(who)).body.challenge as string;
const answer = (challenge: string, code: string) =>
  post('/auth/second-factor', { challenge, code });

describe('a sign-in with a one-time code', () => {
  it('gives no session for the password alone, and one with the code', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const { secret } = await turnOn(owner);
    const first = await password(owner);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      secondFactor: 'required',
      challenge: expect.any(String),
      expiresIn: 300,
    });
    // The challenge is no access token.
    const asToken = await ctx
      .http()
      .get('/api/v1/me')
      .set({ Authorization: `Bearer ${first.body.challenge}` });
    expect(asToken.status).toBe(401);

    const second = await answer(first.body.challenge, appCode(secret));
    expect(second.status).toBe(200);
    expect(second.body.user).toMatchObject({ email: owner.email, secondFactor: true });
    const { rows } = await ctx.pool.query(
      `select after from audit_log where entity_id = $1 and action = 'auth.signed-in' order by created_at desc limit 1`,
      [owner.id],
    );
    expect(rows[0].after).toEqual({ with: 'password and code' });
  });

  it('remembers between the two steps that it is a till', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const { secret } = await turnOn(owner);
    const { challenge } = (
      await post('/auth/login', { email: owner.email, password: PASSWORD, till: true })
    ).body;
    const { accessToken } = (await answer(challenge, appCode(secret))).body;
    const { sessionEndsAt } = (
      await ctx
        .http()
        .get('/api/v1/me')
        .set({ Authorization: `Bearer ${accessToken}` })
    ).body;
    expect((Date.parse(sessionEndsAt) - nowMs()) / 3_600_000).toBeCloseTo(12, 0);
  });

  it('refuses a wrong code, and a right one the second time', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const { secret } = await turnOn(owner);
    const challenge = await challengeFor(owner);
    const right = appCode(secret);
    const wrong = await answer(challenge, right === '000000' ? '000001' : '000000');
    expect([wrong.status, wrong.body.code]).toEqual([401, 'wrong-code']);
    expect((await answer(challenge, right)).status).toBe(200);
    expect((await answer(challenge, right)).status).toBe(401);
    // Two at the same moment with one code: one session.
    wait();
    const both = await Promise.all([1, 2].map(() => answer(challenge, appCode(secret))));
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it('takes a recovery code once', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const { recovery } = await turnOn(owner);
    expect(recovery).toHaveLength(8);
    const typed = recovery[0]!.toLowerCase().replaceAll('-', ' ');
    const r = await answer(await challengeFor(owner), typed);
    expect(r.status).toBe(200);
    expect((await answer(await challengeFor(owner), typed)).status).toBe(401);
    const status = await ctx
      .http()
      .get('/api/v1/me/second-factor')
      .set({ Authorization: `Bearer ${r.body.accessToken}` });
    expect(status.body).toMatchObject({ on: true, recoveryCodesLeft: 7 });
  });

  it('needs the password again when the account has changed in between', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const { secret } = await turnOn(owner);
    const challenge = await challengeFor(owner);
    await post(
      '/me/password',
      { currentPassword: PASSWORD, newPassword: 'quite another passphrase' },
      owner,
    );
    const r = await answer(challenge, appCode(secret));
    expect([r.status, r.body.code]).toEqual([401, 'challenge-expired']);
    expect((await answer('not a challenge', appCode(secret))).body.code).toBe('challenge-expired');
  });

  it('keeps neither the secret nor the recovery codes readable in the database', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const { secret, recovery } = await turnOn(owner);
    const { rows } = await ctx.pool.query(
      `select (select string_agg(s::text, '') from second_factors s where user_id = $1::uuid) as secrets,
              (select string_agg(r::text, '') from recovery_codes r where user_id = $1::uuid) as codes,
              (select string_agg(a::text, '') from audit_log a where entity_id = $1::text) as audit`,
      [owner.id],
    );
    const stored = JSON.stringify(rows[0]);
    expect(stored).not.toContain(secret);
    for (const code of recovery) expect(stored).not.toContain(code);
  });
});

describe('turning one-time codes on and off', () => {
  it('takes the password, and a code from the app before anything changes', async () => {
    const who = await makeStaff(ctx, 'manager');
    const other = await signIn(ctx, who.email);
    const refused = await post('/me/second-factor/start', { password: 'not the password' }, who);
    expect([refused.status, refused.body.code]).toEqual([422, 'wrong-password']);
    const started = await post('/me/second-factor/start', { password: PASSWORD }, who);
    expect(started.body.uri).toContain(`secret=${started.body.secret}`);
    const guess = await post('/me/second-factor/confirm', { code: '12345678' }, who);
    expect([guess.status, guess.body.code]).toEqual([422, 'wrong-code']);
    // Not confirmed: the password is still enough, and the other session goes on.
    expect((await password(who)).body.accessToken).toBeDefined();
    await turnOn(who);
    expect((await ctx.http().get('/api/v1/me').set(who.auth)).status).toBe(200);
    expect((await ctx.http().get('/api/v1/me').set(other.auth)).status).toBe(401);
  });

  it('does not move codes that are on to another phone', async () => {
    const who = await makeStaff(ctx, 'manager');
    const { secret } = await turnOn(who);
    const again = await post('/me/second-factor/start', { password: PASSWORD }, who);
    expect([again.status, again.body.code]).toEqual([409, 'second-factor-on']);
    expect((await post('/me/second-factor/confirm', { code: appCode(secret) }, who)).status).toBe(
      409,
    );
  });

  it('goes off with both the password and a code', async () => {
    const who = await makeStaff(ctx, 'manager');
    const { secret, recovery } = await turnOn(who);
    const off = (body: object) => post('/me/second-factor/off', body, who);
    expect((await off({ password: 'not the password', code: appCode(secret) })).status).toBe(422);
    expect((await off({ password: PASSWORD, code: '12345678' })).status).toBe(422);
    expect((await off({ password: PASSWORD, code: recovery[0] })).status).toBe(204);
    expect((await password(who)).body.accessToken).toBeDefined();
    expect((await off({ password: PASSWORD, code: recovery[1] })).status).toBe(409);
  });

  it('is done for someone else by the owner only, and signs them out', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const manager = await makeStaff(ctx, 'manager');
    await turnOn(manager);
    const path = `/staff/${manager.id}/second-factor/off`;
    expect((await post(path, {}, manager)).status).toBe(403);
    const done = await post(path, {}, owner);
    expect([done.status, done.body.secondFactor]).toEqual([200, false]);
    expect((await ctx.http().get('/api/v1/me').set(manager.auth)).status).toBe(401);
    expect((await password(manager)).body.accessToken).toBeDefined();
    expect((await post(path, {}, owner)).status).toBe(409);
    expect((await post(`/staff/${owner.id}/second-factor/off`, {}, owner)).status).toBe(422);
  });

  it('is done on the command line for an owner nobody else can help', async () => {
    const owner = await makeStaff(ctx, 'owner');
    const manager = await makeStaff(ctx, 'manager');
    await turnOn(owner);
    const run = (email: string) =>
      promisify(execFile)(process.execPath, ['dist/second-factor-off.js'], {
        env: { ...process.env, OWNER_EMAIL: email },
      });
    await expect(run(manager.email)).rejects.toThrow('There is no owner');
    expect((await run(owner.email)).stdout).toContain('off for');
    expect((await password(owner)).body.accessToken).toBeDefined();
    expect((await ctx.http().get('/api/v1/me').set(owner.auth)).status).toBe(401);
  });
});

describe('when owners and managers must have one-time codes', () => {
  let strict: TestContext;
  beforeAll(async () => {
    strict = await startContext({ REQUIRE_SECOND_FACTOR: 'true' });
  });
  afterAll(() => strict.close());

  const products = async (who: Session) => {
    const r = await strict.http().get('/api/v1/products').set(who.auth);
    return [r.status, r.body.mustDo];
  };

  it('opens nothing to them before they are set up', async () => {
    for (const role of ['owner', 'manager'] as const) {
      const who = await makeStaff(strict, role);
      expect(await products(who)).toEqual([403, 'set-up-codes']);
      const me = await strict.http().get('/api/v1/me').set(who.auth);
      expect(me.body.mustDo).toBe('set-up-codes');
      await turnOn(who, strict);
      expect(await products(who)).toEqual([200, undefined]);
      expect((await strict.http().get('/api/v1/me').set(who.auth)).body.mustDo).toBeNull();
    }
  });

  it('leaves cashiers and people from single sign-on alone', async () => {
    const cashier = await makeStaff(strict, 'cashier');
    expect(await products(cashier)).toEqual([200, undefined]);
    const bySso = await makeStaff(strict, 'owner');
    await ctx.pool.query(`update refresh_tokens set method = 'single sign-on' where user_id = $1`, [
      bySso.id,
    ]);
    expect(await products(bySso)).toEqual([200, undefined]);
  });
});
