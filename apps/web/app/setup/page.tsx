import { redirect } from 'next/navigation';
import { logout } from '@/app/login/actions';
import { ChangePassword } from '@/components/change-password';
import { StartOneTimeCodes } from '@/components/one-time-codes';
import { api } from '@/lib/server-api';
import type { Me } from '@/lib/types';

export const metadata = { title: 'Before you start' };

/** What someone has to do before the rest opens. The API keeps everything else closed until then. */
export default async function SetupPage() {
  const me = await api<Me>('/me');
  if (!me.mustDo) redirect('/');
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
      <h1 className="text-xl font-semibold tracking-tight">Welcome, {me.firstName}</h1>
      <section className="card mt-4 p-5">
        {me.mustDo === 'change-password' ? (
          <>
            <h2 className="font-medium">Choose your own password</h2>
            <p className="mt-1 mb-4 text-sm text-muted">
              Someone else chose the one you signed in with. Choose one that only you know, then
              sign in with it.
            </p>
            <ChangePassword />
          </>
        ) : (
          <>
            <h2 className="font-medium">Set up one-time codes</h2>
            <p className="mt-1 mb-4 text-sm text-muted">
              Owners and managers of this shop sign in with their password and a code from their
              phone.
            </p>
            <StartOneTimeCodes />
          </>
        )}
      </section>
      <form action={logout} className="mt-4 text-center">
        <button className="text-sm text-muted hover:underline">Sign out</button>
      </form>
    </main>
  );
}
