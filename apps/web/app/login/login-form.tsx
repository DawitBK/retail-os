'use client';

import { useActionState, useState } from 'react';
import { Notice } from '@/components/ui';
import { setTill, signIn, type LoginState } from './actions';

/** One step for most people, two for those with one-time codes. */
export function LoginForm({ next, till }: { next?: string; till: boolean }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(signIn, {});
  return (
    <form action={action} className="card space-y-4 p-5">
      <input type="hidden" name="next" value={next ?? ''} />
      {state.challenge ? <CodeStep challenge={state.challenge} /> : <PasswordStep till={till} />}
      {state.error ? <Notice tone="bad">{state.error}</Notice> : null}
      <button className="btn btn-primary w-full" disabled={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}

function PasswordStep({ till }: { till: boolean }) {
  return (
    <>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Email</span>
        <input
          className="input"
          name="email"
          type="email"
          autoComplete="username"
          required
          autoFocus
        />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Password</span>
        <input
          className="input"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          defaultChecked={till}
          onChange={(e) => void setTill(e.target.checked)}
        />
        This computer is a shared till
      </label>
    </>
  );
}

function CodeStep({ challenge }: { challenge: string }) {
  const [lost, setLost] = useState(false);
  return (
    <>
      <input type="hidden" name="challenge" value={challenge} />
      <label className="block text-sm">
        <span className="mb-1 block font-medium">
          {lost ? 'One of your recovery codes' : 'Code from your authenticator app'}
        </span>
        <input
          key={String(lost)}
          className="input"
          name="code"
          inputMode={lost ? 'text' : 'numeric'}
          autoComplete={lost ? 'off' : 'one-time-code'}
          autoCapitalize={lost ? 'characters' : undefined}
          maxLength={60}
          required
          autoFocus
        />
      </label>
      <button
        type="button"
        className="text-sm text-brand hover:underline"
        onClick={() => setLost(!lost)}
      >
        {lost ? 'Use the app instead' : 'I do not have my phone'}
      </button>
    </>
  );
}
