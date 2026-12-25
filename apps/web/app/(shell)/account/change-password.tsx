'use client';

import { useState } from 'react';
import { Field, useMutation } from '@/components/form';
import { Notice } from '@/components/ui';

export function ChangePassword() {
  const m = useMutation();
  const [mismatch, setMismatch] = useState(false);
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const newPassword = String(form.get('new'));
        setMismatch(newPassword !== form.get('repeat'));
        if (newPassword !== form.get('repeat')) return;
        const r = await m.run(
          'POST',
          '/me/password',
          { currentPassword: String(form.get('current')), newPassword },
          { refresh: false },
        );
        // Every session has ended, this one too.
        if (r.ok) window.location.href = '/login';
      }}
    >
      <Field label="Current password">
        <input
          className="input"
          name="current"
          type="password"
          autoComplete="current-password"
          required
        />
      </Field>
      <Field
        label="New password"
        hint="At least 12 characters. A few words are easier to remember than symbols."
        error={m.fieldErrors['newPassword']}
      >
        <input
          className="input"
          name="new"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
        />
      </Field>
      <Field
        label="New password again"
        error={mismatch ? 'The two new passwords are not the same.' : undefined}
      >
        <input
          className="input"
          name="repeat"
          type="password"
          autoComplete="new-password"
          required
        />
      </Field>
      {m.error ? <Notice tone="bad">{m.error}</Notice> : null}
      <button className="btn btn-primary" disabled={m.busy}>
        {m.busy ? 'Saving…' : 'Change password'}
      </button>
    </form>
  );
}
