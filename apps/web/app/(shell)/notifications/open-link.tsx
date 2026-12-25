'use client';

import Link from 'next/link';
import { call } from '@/lib/client-api';

/** Going to what a notification is about also marks it as read. */
export function OpenLink({ id, href, read }: { id: string; href: string; read: boolean }) {
  return (
    <Link
      href={href}
      className="text-brand hover:underline"
      onClick={() => {
        if (!read) void call('POST', `/notifications/${id}/read`);
      }}
    >
      Open
    </Link>
  );
}
