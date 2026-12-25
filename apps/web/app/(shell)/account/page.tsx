import { PageHeader } from '@/components/ui';
import { api } from '@/lib/server-api';
import type { User } from '@/lib/types';
import { ChangePassword } from './change-password';

export const metadata = { title: 'Your account' };

export default async function AccountPage() {
  const me = await api<User>('/me');
  return (
    <>
      <PageHeader title="Your account" subtitle={`${me.firstName} ${me.lastName} · ${me.email}`} />
      <section className="card max-w-md p-5">
        <h2 className="font-medium">Change your password</h2>
        <p className="mt-1 mb-4 text-sm text-muted">
          Do this the first time you sign in, so that nobody else knows it. You will be signed out
          on every device and sign in again with the new one.
        </p>
        <ChangePassword />
      </section>
    </>
  );
}
