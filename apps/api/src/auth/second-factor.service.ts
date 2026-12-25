import { Inject, Injectable, Logger } from '@nestjs/common';
import { conflict, ProblemException } from '@retail/kit';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { AUTH_CONFIG, type AuthConfig } from '../common/auth.js';
import { now } from '../common/time.js';
import { DB, type Database, type Tx } from '../db/db.module.js';
import { recoveryCodes, secondFactors, users, type UserRow } from '../db/schema.js';
import {
  base32,
  enrolmentUri,
  matchStep,
  newRecoveryCodes,
  newSecret,
  normaliseCode,
  recoveryHash,
  seal,
  unseal,
} from './totp.js';

export type CodeKind = 'code' | 'recovery code';

/** Keeps each person's one-time code secret and recovery codes. Who may ask for what is decided in AuthService. */
@Injectable()
export class SecondFactorService {
  private readonly logger = new Logger('Auth');

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  /** A new secret to put in an app. Nothing changes at sign-in until a first code has proved that it arrived. */
  async start(user: UserRow): Promise<{ secret: string; uri: string }> {
    const secret = newSecret();
    const row = { secret: seal(secret, this.config.jwtSecret, user.id), lastStep: 0 };
    await this.db.transaction(async (tx) => {
      await this.lockOff(tx, user.id);
      await tx
        .insert(secondFactors)
        .values({ userId: user.id, ...row })
        .onConflictDoUpdate({ target: secondFactors.userId, set: { ...row, createdAt: now() } });
    });
    return { secret: base32(secret), uri: enrolmentUri(secret, user.email) };
  }

  /** The first code from the app turns it on. Returns the recovery codes, which are never shown again, or null. */
  async confirm(tx: Tx, user: UserRow, typed: string): Promise<string[] | null> {
    await this.lockOff(tx, user.id);
    if ((await this.check(tx, user.id, typed)) !== 'code') return null;
    const codes = newRecoveryCodes();
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id));
    await tx
      .insert(recoveryCodes)
      .values(codes.map((code) => ({ userId: user.id, codeHash: recoveryHash(code) })));
    await this.mark(tx, user.id, now());
    return codes;
  }

  /** Whether this is the person's code. A right one is spent by asking, so ask in the transaction that acts on it. */
  async check(tx: Tx, userId: string, typed: string): Promise<CodeKind | null> {
    const code = normaliseCode(typed);
    if (!/^\d{6}$/.test(code)) {
      const [spent] = await tx
        .update(recoveryCodes)
        .set({ usedAt: now() })
        .where(
          and(
            eq(recoveryCodes.userId, userId),
            eq(recoveryCodes.codeHash, recoveryHash(code)),
            isNull(recoveryCodes.usedAt),
          ),
        )
        .returning({ id: recoveryCodes.id });
      return spent ? 'recovery code' : null;
    }
    const [row] = await tx
      .select()
      .from(secondFactors)
      .where(eq(secondFactors.userId, userId))
      .for('update');
    if (!row) return null;
    const step = matchStep(this.open(row.secret, userId), code, now(), row.lastStep);
    if (step === null) return null;
    await tx.update(secondFactors).set({ lastStep: step }).where(eq(secondFactors.userId, userId));
    return 'code';
  }

  /** Forget the secret and the recovery codes: the password alone is enough again. */
  async remove(tx: Tx, userId: string): Promise<void> {
    await tx.delete(secondFactors).where(eq(secondFactors.userId, userId));
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await this.mark(tx, userId, null);
  }

  async recoveryCodesLeft(userId: string): Promise<number> {
    const [row] = await this.db
      .select({ left: count() })
      .from(recoveryCodes)
      .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
    return row?.left ?? 0;
  }

  private async mark(tx: Tx, userId: string, since: Date | null): Promise<void> {
    await tx
      .update(users)
      .set({ secondFactorSince: since, version: sql`${users.version} + 1`, updatedAt: now() })
      .where(eq(users.id, userId));
  }

  /** Replacing codes that are on would let a session alone move them to another phone. */
  private async lockOff(tx: Tx, userId: string): Promise<void> {
    const [row] = await tx
      .select({ since: users.secondFactorSince })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (row?.since) {
      throw conflict('second-factor-on', 'One-time codes are already on. Turn them off first.');
    }
  }

  private open(sealed: string, userId: string): Buffer {
    try {
      return unseal(sealed, this.config.jwtSecret, userId);
    } catch {
      this.logger.error(
        `The one-time code secret of ${userId} does not open: JWT_SECRET is not the one it was stored with`,
      );
      throw new ProblemException(
        503,
        'second-factor-unreadable',
        'One-time codes cannot be checked',
        'The key of this server was changed. Use a recovery code, or ask the owner to turn your one-time codes off.',
      );
    }
  }
}
