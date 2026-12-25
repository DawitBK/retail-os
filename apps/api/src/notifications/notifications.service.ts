import { Inject, Injectable } from '@nestjs/common';
import { notFound, toPage } from '@retail/kit';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Principal } from '../common/auth.js';
import { now } from '../common/time.js';
import { DB, type Database } from '../db/db.module.js';
import { notifications } from '../db/schema.js';
import type { ListNotificationsQuery, NotificationDto } from './notifications.contract.js';

/** A person's own notifications; nobody else's, whatever their role. */
@Injectable()
export class NotificationsService {
  constructor(@Inject(DB) private readonly db: Database) {}

  async list(actor: Principal, query: ListNotificationsQuery) {
    const where = and(
      eq(notifications.userId, actor.userId),
      query.unread ? isNull(notifications.readAt) : undefined,
    );
    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(notifications)
        .where(where)
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(notifications).where(where),
    ]);
    const items: NotificationDto[] = rows.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      body: n.body,
      link: n.link,
      read: n.readAt !== null,
      createdAt: n.createdAt.toISOString(),
    }));
    return toPage(items, totals[0]?.total ?? 0, query);
  }

  async unreadCount(actor: Principal): Promise<{ count: number }> {
    const [row] = await this.db
      .select({ total: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, actor.userId), isNull(notifications.readAt)));
    return { count: row?.total ?? 0 };
  }

  /** Reading it again changes nothing. Someone else's answers like one that does not exist. */
  async read(actor: Principal, id: string): Promise<void> {
    const updated = await this.db
      .update(notifications)
      .set({ readAt: sql`coalesce(${notifications.readAt}, ${now().toISOString()}::timestamptz)` })
      .where(and(eq(notifications.id, id), eq(notifications.userId, actor.userId)))
      .returning({ id: notifications.id });
    if (updated.length === 0) throw notFound(`Notification ${id} does not exist`);
  }

  async readAll(actor: Principal): Promise<{ updated: number }> {
    const updated = await this.db
      .update(notifications)
      .set({ readAt: now() })
      .where(and(eq(notifications.userId, actor.userId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return { updated: updated.length };
  }
}
