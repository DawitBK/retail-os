import { notFound, redirect } from 'next/navigation';
import { ActionButton } from '@/components/form';
import { SessionList } from '@/components/session-list';
import { PageHeader } from '@/components/ui';
import { api, apiOrNull } from '@/lib/server-api';
import type { Me, Session } from '@/lib/types';

export const metadata = { title: 'Sessions' };

export default async function StaffSessionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await api<Me>('/me');
  if (me.role !== 'owner') redirect('/');
  const found = await apiOrNull<{ name: string; sessions: Session[] }>(
    `/staff/${encodeURIComponent(id)}/sessions`,
  );
  if (!found) notFound();
  return (
    <>
      <PageHeader title="Sessions" subtitle={`Where ${found.name} is signed in.`} />
      <section className="card max-w-xl p-5">
        <SessionList sessions={found.sessions} />
        {found.sessions.length > 0 ? (
          <div className="mt-3">
            <ActionButton
              danger
              label="Sign out everywhere"
              path={`/staff/${id}/sessions/end`}
              confirm={`Sign ${found.name} out on every device?`}
            />
          </div>
        ) : null}
      </section>
    </>
  );
}
