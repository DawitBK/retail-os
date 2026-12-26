import { notFound, redirect } from 'next/navigation';
import { ActionButton } from '@/components/form';
import { SessionList } from '@/components/session-list';
import { PageHeader } from '@/components/ui';
import { api, apiOrNull } from '@/lib/server-api';
import type { Me, Session } from '@/lib/types';

export const metadata = { title: 'Sign-in' };

export default async function StaffSignInPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await api<Me>('/me');
  if (me.role !== 'owner') redirect('/');
  const found = await apiOrNull<{ name: string; secondFactor: boolean; sessions: Session[] }>(
    `/staff/${encodeURIComponent(id)}/sessions`,
  );
  if (!found) notFound();
  return (
    <>
      <PageHeader title={found.name} subtitle="How this person signs in." />
      <div className="grid max-w-4xl items-start gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="mb-2 font-medium">Where they are signed in</h2>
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
        <section className="card p-5">
          <h2 className="font-medium">One-time codes</h2>
          {found.secondFactor ? (
            <>
              <p className="mt-1 mb-4 text-sm text-muted">
                On. Turn them off only when the phone and the recovery codes are both lost, and make
                sure it is really this person who asks. They are signed out everywhere.
              </p>
              {id === me.id ? (
                <p className="text-sm">Your own are on Your account.</p>
              ) : (
                <ActionButton
                  danger
                  label="Turn off"
                  path={`/staff/${id}/second-factor/off`}
                  confirm={`Let ${found.name} sign in with the password alone?`}
                />
              )}
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">
              Off. They can turn them on themselves, on Your account.
            </p>
          )}
        </section>
      </div>
    </>
  );
}
