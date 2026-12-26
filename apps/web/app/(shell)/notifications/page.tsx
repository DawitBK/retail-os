import Link from 'next/link';
import { ActionButton } from '@/components/form';
import { Badge, Empty, PageHeader, Pager, num, type Tone } from '@/components/ui';
import { formatDateTime, label } from '@/lib/format';
import { api, qs } from '@/lib/server-api';
import type { Notification, Page } from '@/lib/types';
import { OpenLink } from './open-link';

export const metadata = { title: 'Notifications' };

const TONE: Record<Notification['kind'], Tone> = {
  OUT_OF_STOCK: 'bad',
  LOW_STOCK: 'warn',
  YEAR_CLOSED: 'info',
  ACCOUNT_LOCKED: 'bad',
  APPROVAL_NEEDED: 'warn',
  APPROVAL_DECIDED: 'info',
};

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ unread?: string; offset?: string }>;
}) {
  const sp = await searchParams;
  const unread = sp.unread === 'true' ? 'true' : undefined;
  const [data, { count }] = await Promise.all([
    api<Page<Notification>>(`/notifications${qs({ unread, offset: num(sp.offset), limit: 25 })}`),
    api<{ count: number }>('/notifications/unread-count'),
  ]);

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle={count === 0 ? 'You have read everything.' : `${count} not read yet`}
        actions={
          <>
            <Link className="btn" href={unread ? '/notifications' : '/notifications?unread=true'}>
              {unread ? 'Show all' : 'Show unread'}
            </Link>
            {count > 0 ? (
              <ActionButton label="Mark all as read" path="/notifications/read-all" />
            ) : null}
          </>
        }
      />
      {data.items.length === 0 ? (
        <Empty>
          {unread
            ? 'Nothing unread.'
            : 'Nothing yet. You will hear here when a product runs low and when a year is closed.'}
        </Empty>
      ) : (
        <ul className="space-y-2">
          {data.items.map((n) => (
            <li key={n.id} className="card flex items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={TONE[n.kind]}>{label(n.kind)}</Badge>
                  <span className={`text-sm ${n.read ? 'text-muted' : 'font-medium'}`}>
                    {n.title}
                  </span>
                  {n.read ? null : <span className="sr-only">Not read</span>}
                </div>
                <p className="mt-1 text-sm break-words text-muted">{n.body}</p>
                <p className="mt-1 text-xs text-muted">{formatDateTime(n.createdAt)}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-2 text-sm">
                <OpenLink id={n.id} href={n.link} read={n.read} />
                {n.read ? null : (
                  <ActionButton label="Mark as read" path={`/notifications/${n.id}/read`} />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pager page={data.page} path="/notifications" params={{ unread }} />
    </>
  );
}
