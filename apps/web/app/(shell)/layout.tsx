import type { ReactNode } from 'react';
import { logout } from '@/app/login/actions';
import { Icon } from '@/components/icons';
import { ShellFrame } from '@/components/shell-frame';
import { Notice } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { api, apiOrNull } from '@/lib/server-api';
import type { Me } from '@/lib/types';

export default async function ShellLayout({ children }: { children: ReactNode }) {
  const me = await api<Me>('/me');
  const endsSoon = Date.parse(me.sessionEndsAt) - Date.now() < 30 * 60_000;
  const [alerts, unread] = await Promise.all([
    apiOrNull<{ critical: number; warning: number; info: number }>('/alerts/count'),
    apiOrNull<{ count: number }>('/notifications/unread-count'),
  ]);
  const urgent = alerts ? alerts.critical + alerts.warning : 0;

  return (
    <ShellFrame
      name={`${me.firstName} ${me.lastName}`}
      role={me.role}
      badges={{ '/alerts': urgent, '/notifications': unread?.count ?? 0 }}
      signOut={
        <form action={logout}>
          <button className="btn !min-h-8 !px-2.5" aria-label="Sign out" title="Sign out">
            <Icon name="signout" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </form>
      }
    >
      {endsSoon ? (
        <div className="no-print mb-4">
          <Notice>
            You will be signed out at {formatDateTime(me.sessionEndsAt)}. Finish what you are doing,
            then sign out and in again.
          </Notice>
        </div>
      ) : null}
      {children}
    </ShellFrame>
  );
}
