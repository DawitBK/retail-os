'use client';

import { useState } from 'react';
import { Field, useMutation } from '@/components/form';
import { Notice } from '@/components/ui';
import { formatMoney, parseMoney } from '@/lib/format';

/** Asks what is there, and says nothing about what should be. */
export function CountCash() {
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [handedIn, setHandedIn] = useState<number | null>(null);
  const m = useMutation();
  const minor = parseMoney(amount);
  return (
    <form
      className="card max-w-md space-y-3 p-5"
      onSubmit={async (e) => {
        e.preventDefault();
        if (minor === null) return;
        const r = await m.run('POST', '/cash-counts', {
          countedMinor: minor,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        });
        if (!r.ok) return;
        setHandedIn(minor);
        setAmount('');
        setNotes('');
      }}
    >
      <Field
        label="Cash counted"
        hint="All the cash in the shop after closing: every drawer and the safe."
        error={amount && minor === null ? 'That is not an amount' : m.fieldErrors['countedMinor']}
      >
        <input
          className="input"
          inputMode="decimal"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setHandedIn(null);
          }}
          required
        />
      </Field>
      <Field label="Note (optional)" error={m.fieldErrors['notes']}>
        <input
          className="input"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={500}
        />
      </Field>
      {m.error ? <Notice tone="bad">{m.error}</Notice> : null}
      {handedIn !== null ? (
        <Notice tone="good">{formatMoney(handedIn)} handed in. Thank you.</Notice>
      ) : null}
      <button className="btn btn-primary" disabled={m.busy || minor === null}>
        Hand in the count
      </button>
    </form>
  );
}
