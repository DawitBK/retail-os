import { ChangePassword } from '@/components/change-password';
import { ActionButton } from '@/components/form';
import { OneTimeCodes } from '@/components/one-time-codes';
import { SessionList } from '@/components/session-list';
import { PageHeader } from '@/components/ui';
import { api } from '@/lib/server-api';
import type { Me, SecondFactor, Session } from '@/lib/types';

export const metadata = { title: 'Your account' };

export default async function AccountPage() {
  const [me, { sessions }, codes] = await Promise.all([
    api<Me>('/me'),
    api<{ sessions: Session[] }>('/me/sessions'),
    api<SecondFactor>('/me/second-factor'),
  ]);
  return (
    <>
      <PageHeader title="Your account" subtitle={`${me.firstName} ${me.lastName} · ${me.email}`} />
      <div className="grid max-w-4xl items-start gap-4 lg:grid-cols-2">
        <div className="grid gap-4">
          <section className="card p-5">
            <h2 className="font-medium">One-time codes</h2>
            <OneTimeCodes status={codes} />
          </section>
          <section className="card p-5">
            <h2 className="font-medium">Change your password</h2>
            <p className="mt-1 mb-4 text-sm text-muted">
              You will be signed out on every device and sign in again with the new one.
            </p>
            <ChangePassword />
          </section>
        </div>
        <section className="card p-5">
          <h2 className="font-medium">Where you are signed in</h2>
          <p className="mt-1 mb-2 text-sm text-muted">
            End what you do not recognise, and then change your password.
          </p>
          <SessionList sessions={sessions} own />
          {sessions.length > 1 ? (
            <div className="mt-3">
              <ActionButton label="Sign out everywhere else" path="/me/sessions/end-others" />
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}
