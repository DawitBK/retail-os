import { ActionButton, ReasonButton } from '@/components/form';
import { Badge, Empty, PageHeader, Pager, Table, num, statusTone } from '@/components/ui';
import { formatDateTime, formatMoney, label } from '@/lib/format';
import { FLOOR, MANAGERS, WATCHERS, can } from '@/lib/roles';
import { api, qs } from '@/lib/server-api';
import type { CashCount, Me, Page } from '@/lib/types';
import { CountCash } from './count-cash';

export const metadata = { title: 'Cash count' };

export default async function CashCountsPage({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string }>;
}) {
  const sp = await searchParams;
  const me = await api<Me>('/me');
  const data = await api<Page<CashCount>>(
    `/cash-counts${qs({ offset: num(sp.offset), limit: 25 })}`,
  );
  const office = can(me.role, WATCHERS);
  const manager = can(me.role, MANAGERS);
  const head = ['Count', '>Counted', ...(office ? ['>In the books', '>Difference', ''] : [])];

  return (
    <>
      <PageHeader
        title="Cash count"
        subtitle="Count the cash at closing. A difference is booked only when it has been accepted."
      />
      {can(me.role, FLOOR) ? <CountCash /> : null}
      <h2 className="mt-6 mb-2 text-sm font-semibold">{office ? 'Counts' : 'Your counts'}</h2>
      {data.items.length === 0 ? (
        <Empty>Nothing was counted yet.</Empty>
      ) : (
        <Table head={head}>
          {data.items.map((c) => (
            <tr key={c.id}>
              <td className="td">
                <div className="flex items-center gap-2 font-medium">
                  {c.number}
                  {c.status ? <Badge tone={statusTone(c.status)}>{label(c.status)}</Badge> : null}
                </div>
                <div className="text-xs text-muted">
                  {formatDateTime(c.createdAt)}
                  {office ? `, ${c.countedBy.name}` : ''}
                </div>
                {c.notes ? <div className="text-xs text-muted">{c.notes}</div> : null}
                {c.decisionNote ? (
                  <div className="text-xs text-muted">Decision: {c.decisionNote}</div>
                ) : null}
              </td>
              <td className="td text-right tabular-nums">{formatMoney(c.countedMinor)}</td>
              {office ? (
                <>
                  <td className="td text-right tabular-nums">{formatMoney(c.expectedMinor)}</td>
                  <td
                    className={`td text-right tabular-nums ${c.differenceMinor ? 'text-bad' : ''}`}
                  >
                    {formatMoney(c.differenceMinor)}
                  </td>
                  <td className="td">
                    {manager && c.status === 'PENDING' ? (
                      <div className="flex justify-end gap-2">
                        <ActionButton
                          primary
                          label="Accept"
                          path={`/cash-counts/${c.id}/accept`}
                          confirm={`Book a difference of ${formatMoney(c.differenceMinor)}?`}
                        />
                        <ReasonButton
                          danger
                          label="Count again"
                          title={`Reject ${c.number} and count again`}
                          path={`/cash-counts/${c.id}/reject`}
                          field="note"
                          confirmLabel="Reject the count"
                        />
                      </div>
                    ) : null}
                  </td>
                </>
              ) : null}
            </tr>
          ))}
        </Table>
      )}
      <Pager page={data.page} path="/cash-counts" params={{}} />
    </>
  );
}
