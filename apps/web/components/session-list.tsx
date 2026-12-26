import { ActionButton } from '@/components/form';
import { Badge } from '@/components/ui';
import { deviceName } from '@/lib/device';
import { formatDateTime } from '@/lib/format';
import type { Session } from '@/lib/types';

/** Open sessions, one line each. `own`: they are the viewer's, who may end them one by one. */
export function SessionList({ sessions, own }: { sessions: Session[]; own?: boolean }) {
  if (sessions.length === 0) return <p className="text-sm text-muted">Not signed in anywhere.</p>;
  return (
    <ul className="divide-y divide-line">
      {sessions.map((s) => (
        <li key={s.id} className="flex items-center justify-between gap-3 py-3 text-sm">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-medium">
              {deviceName(s.device)}
              {s.till ? <Badge>Till</Badge> : null}
              {s.current ? <Badge tone="good">This one</Badge> : null}
            </div>
            <p className="mt-0.5 text-xs break-words text-muted">
              Since {formatDateTime(s.startedAt)}, last used {formatDateTime(s.lastUsedAt)}
              {s.address ? `, from ${s.address}` : ''}. Ends {formatDateTime(s.endsAt)}.
            </p>
          </div>
          {own && !s.current ? (
            <div className="shrink-0">
              <ActionButton label="Sign out" path={`/me/sessions/${s.id}/end`} />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
