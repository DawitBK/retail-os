import { pageSchema, paginationQuerySchema } from '@retail/kit';
import { z } from 'zod';
import { APPROVAL_KINDS, APPROVAL_STATUSES } from '../db/schema.js';

export const idParamsSchema = z.object({ id: z.uuid() });

export const approvalSchema = z.object({
  id: z.uuid(),
  kind: z.enum(APPROVAL_KINDS),
  subjectId: z
    .uuid()
    .nullable()
    .describe('The sale or the expense; a discount on a new sale has none'),
  amountMinor: z.number().int().min(0),
  summary: z.string(),
  reason: z.string().nullable(),
  status: z.enum(APPROVAL_STATUSES),
  requestedBy: z.object({ id: z.uuid(), name: z.string() }),
  createdAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  decisionNote: z.string().nullable(),
  goodUntil: z.iso.datetime().nullable().describe('An approval that is not used by then is void'),
});
export type ApprovalDto = z.output<typeof approvalSchema>;

export const listApprovalsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(APPROVAL_STATUSES).optional(),
});
export type ListApprovalsQuery = z.output<typeof listApprovalsQuerySchema>;
export const approvalPageSchema = pageSchema(approvalSchema);

export const approveSchema = z
  .object({ note: z.string().trim().min(3).max(500).optional() })
  .strict();
export type Approve = z.output<typeof approveSchema>;
export const rejectSchema = z.object({ note: z.string().trim().min(3).max(500) }).strict();
export type Reject = z.output<typeof rejectSchema>;
