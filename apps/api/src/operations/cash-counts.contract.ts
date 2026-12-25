import { pageSchema, paginationQuerySchema } from '@retail/kit';
import { z } from 'zod';
import { CASH_COUNT_STATUSES } from '../db/schema.js';

export const cashCountSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  countedMinor: z.number().int().min(0),
  expectedMinor: z
    .number()
    .int()
    .nullable()
    .describe('Cash in hand in the books at that moment. Empty for a cashier'),
  differenceMinor: z
    .number()
    .int()
    .nullable()
    .describe('Counted minus expected; negative is missing. Empty for a cashier'),
  status: z.enum(CASH_COUNT_STATUSES).nullable().describe('Empty for a cashier'),
  notes: z.string().nullable(),
  countedBy: z.object({ id: z.uuid(), name: z.string() }),
  decidedAt: z.iso.datetime().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type CashCountDto = z.output<typeof cashCountSchema>;

/** There is no expected amount in a request, and none is shown before counting: a count that knows the answer proves nothing. */
export const createCashCountSchema = z
  .object({
    countedMinor: z.number().int().min(0).max(1_000_000_000_00),
    notes: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type CreateCashCount = z.output<typeof createCashCountSchema>;

export const listCashCountsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(CASH_COUNT_STATUSES).optional(),
});
export type ListCashCountsQuery = z.output<typeof listCashCountsQuerySchema>;
export const cashCountPageSchema = pageSchema(cashCountSchema);
