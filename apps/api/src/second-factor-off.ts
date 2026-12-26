import 'reflect-metadata';
import { parseEnv } from '@retail/kit';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { z } from 'zod';
import { recordAudit } from './common/audit.js';
import * as schema from './db/schema.js';

/**
 * Turn one-time codes off for an owner who lost both the phone and the recovery codes, when no other owner is
 * left to do it on the Staff page:
 *   OWNER_EMAIL=... node dist/second-factor-off.js
 * Whoever can run this can already read and write the database. It is put on record, and ends the sessions.
 */
const env = parseEnv(
  z.object({
    DATABASE_URL: z.string().min(1),
    OWNER_EMAIL: z.string().trim().toLowerCase().pipe(z.email()),
  }),
);

const { recoveryCodes, refreshTokens, secondFactors, users } = schema;
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1 });
try {
  const done = await drizzle(pool, { schema }).transaction(async (tx) => {
    const [owner] = await tx
      .update(users)
      .set({ secondFactorSince: null, version: sql`${users.version} + 1` })
      .where(
        and(eq(users.email, env.OWNER_EMAIL), eq(users.role, 'owner'), isNull(users.deletedAt)),
      )
      .returning({ id: users.id });
    if (!owner) return false;
    await tx.delete(secondFactors).where(eq(secondFactors.userId, owner.id));
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, owner.id));
    await tx
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.userId, owner.id), isNull(refreshTokens.revokedAt)));
    await recordAudit(tx, {
      actor: 'command-line',
      action: 'auth.second-factor-off',
      entityType: 'user',
      entityId: owner.id,
    });
    return true;
  });
  if (done) {
    process.stdout.write(`One-time codes are off for ${env.OWNER_EMAIL}\n`);
  } else {
    process.stderr.write(`There is no owner with the email ${env.OWNER_EMAIL}\n`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
