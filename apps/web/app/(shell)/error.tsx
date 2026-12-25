'use client';

import { Notice } from '@/components/ui';

/** Shown in place of a page that failed, with the menu still around it. */
export default function PageError({ retry }: { retry: () => void }) {
  return (
    <div className="max-w-md space-y-3">
      <Notice tone="bad">This page could not be loaded.</Notice>
      <button type="button" className="btn" onClick={retry}>
        Try again
      </button>
    </div>
  );
}
