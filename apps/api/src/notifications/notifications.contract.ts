import { pageSchema, paginationQuerySchema } from '@retail/kit';
import { z } from 'zod';
import { NOTIFICATION_KINDS } from '../db/schema.js';

export const idParamsSchema = z.object({ id: z.uuid() });

export const notificationSchema = z.object({
  id: z.uuid(),
  kind: z.enum(NOTIFICATION_KINDS),
  title: z.string(),
  body: z.string(),
  link: z.string().describe('A page of the web app'),
  read: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type NotificationDto = z.output<typeof notificationSchema>;
export const notificationPageSchema = pageSchema(notificationSchema);

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  unread: z
    .enum(['true', 'false'])
    .optional()
    .describe('true: only what you have not read')
    .transform((v) => v === 'true'),
});
export type ListNotificationsQuery = z.output<typeof listNotificationsQuerySchema>;

export const unreadCountSchema = z.object({ count: z.number().int().min(0) });
export const readAllSchema = z.object({ updated: z.number().int().min(0) });
