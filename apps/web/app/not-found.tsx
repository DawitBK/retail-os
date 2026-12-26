import Link from 'next/link';

export const metadata = { title: 'Not found' };

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4 text-center">
      <h1 className="text-xl font-semibold tracking-tight">There is no such page</h1>
      <p className="mt-1 text-sm text-muted">
        The address may be wrong, or what it showed is gone.
      </p>
      <Link className="btn btn-primary mt-4" href="/">
        Go to the start
      </Link>
    </main>
  );
}
