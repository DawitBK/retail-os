import { createHash } from 'node:crypto';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { conflict, unprocessable, ZodValidationPipe } from '@retail/kit';
import { and, eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { OwnerApprovalNeeded } from '../approvals/owner-approval.js';
import type { Database, Tx } from '../db/db.module.js';
import { idempotencyKeys } from '../db/schema.js';
import type { Principal } from './auth.js';

export const idempotencyHeaderSchema = z.object({
  'idempotency-key': z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe('Replays the stored response when the same key is sent again'),
});
const headerPipe = new ZodValidationPipe(idempotencyHeaderSchema);

/** A request that carries an `Idempotency-Key`: whoever sends it again gets the first answer, not a second record. */
export interface OnceKey {
  userId: string;
  key: string;
  /** What was asked. The same key with anything else is a mistake, and is refused. */
  request: string;
  status: number;
  replayed: () => void;
}

/** The request's `Idempotency-Key`, for `runOnce`. Every route that records money or stock takes one. */
export const Once = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const http = context.switchToHttp();
  const req = http.getRequest<Request & { principal: Principal }>();
  const res = http.getResponse<Response>();
  const key = headerPipe.transform(req.headers)['idempotency-key'];
  if (!key) return undefined;
  const once: OnceKey = {
    userId: req.principal.userId,
    key,
    request: JSON.stringify([req.method, req.path, req.body ?? null]),
    status: res.statusCode,
    replayed: () => res.setHeader('Idempotent-Replay', 'true'),
  };
  return once;
});

/**
 * Run `work` in one transaction. With a key the first call stores its answer in the same transaction, and a
 * repeat of it returns that stored answer instead of doing the work again. A concurrent duplicate blocks on
 * the key insert until the first transaction commits, then replays. Work that fails stores nothing, so the
 * same key may try again. The same key with a different request is rejected (422).
 */
export async function runOnce<T>(
  db: Database,
  once: OnceKey | undefined,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  try {
    return await inOneTransaction(db, once, work);
  } catch (e) {
    // The work is undone by now, so the question to the owner is written down on its own.
    if (e instanceof OwnerApprovalNeeded) throw await e.record(db);
    throw e;
  }
}

function inOneTransaction<T>(
  db: Database,
  once: OnceKey | undefined,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    if (!once) return work(tx);
    const { userId, key } = once;
    const requestHash = createHash('sha256').update(once.request).digest('hex');
    const mine = and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key));
    const claimed = await tx
      .insert(idempotencyKeys)
      .values({ userId, key, requestHash })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (claimed.length === 0) {
      const [stored] = await tx.select().from(idempotencyKeys).where(mine);
      if (!stored || stored.responseBody === null || stored.responseStatus === null) {
        throw conflict('idempotency-in-progress', 'Request still in progress');
      }
      if (stored.requestHash !== requestHash) {
        throw unprocessable(
          'idempotency-key-reuse',
          'Idempotency key reused',
          'This key was already used with a different request',
        );
      }
      once.replayed();
      return stored.responseBody as T;
    }
    const body = await work(tx);
    await tx
      .update(idempotencyKeys)
      .set({ responseStatus: once.status, responseBody: body })
      .where(mine);
    return body;
  });
}
