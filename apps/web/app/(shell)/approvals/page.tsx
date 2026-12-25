import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionButton, ReasonButton } from '@/components/form';
import { Badge, Empty, PageHeader, Pager, num, statusTone } from '@/components/ui';
import { formatDateTime, formatMoney, label } from '@/lib/format';
import { MANAGERS, can } from '@/lib/roles';
import { api, qs } from '@/lib/server-api';
import type { Approval, Me, Page } from '@/lib/types';

export const metadata = { title: 'Approvals' };

const KIND: Record<Approval['kind'], string> = {
  SALE_DISCOUNT: 'Discount',
  SALE_RETURN: 'Refund',
  SALE_VOID: 'Void sale',
  EXPENSE_VOID: 'Void expense',
};

/** Where the thing that was approved is done. */
const WHERE: Record<Approval['kind'], (id: string | null) => { href: string; label: string }> = {
  SALE_DISCOUNT: () => ({ href: '/till', label: 'Open the till' }),
  SALE_RETURN: (id) => ({ href: `/sales/${id}`, label: 'Open the sale' }),
  SALE_VOID: (id) => ({ href: `/sales/${id}`, label: 'Open the sale' }),
  EXPENSE_VOID: () => ({ href: '/accounting/expenses', label: 'Open the expenses' }),
};

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string }>;
}) {
  const sp = await searchParams;
  const me = await api<Me>('/me');
  if (!can(me.role, MANAGERS)) redirect('/');
  const owner = me.role === 'owner';
  const data = await api<Page<Approval>>(`/approvals${qs({ offset: num(sp.offset), limit: 25 })}`);

  return (
    <>
      <PageHeader
        title="Approvals"
        subtitle={
          owner
            ? 'Refunds, voids and discounts above the limit wait here for you.'
            : 'What you asked the owner. Once something is approved, do exactly the same again.'
        }
      />
      {data.items.length === 0 ? (
        <Empty>Nothing was asked yet.</Empty>
      ) : (
        <ul className="card divide-y divide-line">
          {data.items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0 flex-1 basis-72 text-sm">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  {KIND[a.kind]} of {formatMoney(a.amountMinor)}
                  <Badge tone={statusTone(a.status)}>{label(a.status)}</Badge>
                </div>
                <p className="mt-1">{a.summary}</p>
                {a.reason ? <p className="mt-1 text-muted">Reason: {a.reason}</p> : null}
                {a.decisionNote ? (
                  <p className="mt-1 text-muted">The owner says: {a.decisionNote}</p>
                ) : null}
                <p className="mt-1 text-xs text-muted">
                  {owner ? `${a.requestedBy.name}, ` : ''}
                  {formatDateTime(a.createdAt)}
                  {a.status === 'APPROVED' && a.goodUntil
                    ? `. Good until ${formatDateTime(a.goodUntil)}`
                    : ''}
                </p>
              </div>
              {owner && a.status === 'PENDING' ? (
                <div className="flex gap-2">
                  <ActionButton
                    primary
                    label="Approve"
                    path={`/approvals/${a.id}/approve`}
                    confirm={`Allow this once? ${formatMoney(a.amountMinor)}`}
                  />
                  <ReasonButton
                    danger
                    label="Refuse"
                    title="Refuse this request"
                    path={`/approvals/${a.id}/reject`}
                    field="note"
                  />
                </div>
              ) : !owner && a.status === 'APPROVED' ? (
                <Link className="btn" href={WHERE[a.kind](a.subjectId).href}>
                  {WHERE[a.kind](a.subjectId).label}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <Pager page={data.page} path="/approvals" params={{}} />
    </>
  );
}
