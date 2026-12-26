'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field, useMutation } from '@/components/form';
import { Notice } from '@/components/ui';
import { formatDate } from '@/lib/format';
import { qrCode, qrPath } from '@/lib/qr';
import type { SecondFactor } from '@/lib/types';

/** On your own account: turn one-time codes on, or off again. */
export function OneTimeCodes({ status }: { status: SecondFactor }) {
  // Turning them on refreshes nothing until the recovery codes have been read, so this only changes after that.
  if (!status.on) {
    return (
      <>
        <p className="mt-1 mb-4 text-sm text-muted">
          With a code from your phone after your password, a stolen password alone opens nothing.
        </p>
        <StartOneTimeCodes />
      </>
    );
  }
  return (
    <>
      <p className="mt-1 mb-4 text-sm text-muted">
        On{status.since ? ` since ${formatDate(status.since)}` : ''}. {status.recoveryCodesLeft} of
        your recovery codes {status.recoveryCodesLeft === 1 ? 'is' : 'are'} left. For a new phone,
        or new recovery codes, turn them off and on again.
      </p>
      <EndOneTimeCodes />
    </>
  );
}

interface Secret {
  secret: string;
  uri: string;
}

/** Password, then the QR code and a first code, then the recovery codes. */
export function StartOneTimeCodes() {
  const router = useRouter();
  const m = useMutation();
  const [secret, setSecret] = useState<Secret | null>(null);
  const [recovery, setRecovery] = useState<string[] | null>(null);

  if (recovery) {
    return (
      <div className="space-y-4 text-sm">
        <Notice tone="good">One-time codes are on.</Notice>
        <p>
          Keep these recovery codes somewhere safe that is not your phone. Each one signs you in
          once when you do not have it. They are not shown again.
        </p>
        <ul className="rounded border border-line p-3 font-mono text-xs leading-6">
          {recovery.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <button type="button" className="btn btn-primary" onClick={() => router.refresh()}>
          I have kept them
        </button>
      </div>
    );
  }
  if (secret) {
    return (
      <form
        key="confirm"
        className="space-y-4 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          const code = String(new FormData(e.currentTarget).get('code'));
          const r = await m.run<{ recoveryCodes: string[] }>(
            'POST',
            '/me/second-factor/confirm',
            { code },
            { refresh: false },
          );
          if (r.data) setRecovery(r.data.recoveryCodes);
        }}
      >
        <p>Scan this with an authenticator app on your phone, then enter the code it shows.</p>
        <QrImage text={secret.uri} />
        <details>
          <summary className="cursor-pointer text-muted">Cannot scan it?</summary>
          <p className="mt-2">
            Type this key into the app: <br />
            <span className="font-mono text-xs break-all">
              {secret.secret.match(/.{1,4}/g)?.join(' ')}
            </span>
          </p>
        </details>
        <Field label="Code from the app" error={m.fieldErrors['code']}>
          <input
            className="input"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            minLength={6}
            maxLength={10}
            required
            autoFocus
          />
        </Field>
        {m.error && !m.fieldErrors['code'] ? <Notice tone="bad">{m.error}</Notice> : null}
        <button className="btn btn-primary" disabled={m.busy}>
          {m.busy ? 'Checking…' : 'Turn on'}
        </button>
      </form>
    );
  }
  return (
    <form
      key="start"
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const password = String(new FormData(e.currentTarget).get('password'));
        const r = await m.run<Secret>(
          'POST',
          '/me/second-factor/start',
          { password },
          { refresh: false },
        );
        if (r.data) setSecret(r.data);
      }}
    >
      <PasswordField error={m.fieldErrors['password']} />
      {m.error && !m.fieldErrors['password'] ? <Notice tone="bad">{m.error}</Notice> : null}
      <button className="btn btn-primary" disabled={m.busy}>
        Set up one-time codes
      </button>
    </form>
  );
}

function EndOneTimeCodes() {
  const m = useMutation();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className="btn text-bad" onClick={() => setOpen(true)}>
        Turn off
      </button>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        await m.run('POST', '/me/second-factor/off', {
          password: String(form.get('password')),
          code: String(form.get('code')),
        });
      }}
    >
      <PasswordField error={m.fieldErrors['password']} />
      <Field label="Code from the app, or a recovery code" error={m.fieldErrors['code']}>
        <input
          className="input"
          name="code"
          autoComplete="one-time-code"
          minLength={6}
          maxLength={60}
          required
        />
      </Field>
      {m.error && !m.fieldErrors['password'] && !m.fieldErrors['code'] ? (
        <Notice tone="bad">{m.error}</Notice>
      ) : null}
      <button className="btn btn-danger" disabled={m.busy}>
        Turn off one-time codes
      </button>
    </form>
  );
}

function PasswordField({ error }: { error?: string }) {
  return (
    <Field label="Your password" error={error}>
      <input
        className="input"
        name="password"
        type="password"
        autoComplete="current-password"
        required
      />
    </Field>
  );
}

function QrImage({ text }: { text: string }) {
  const rows = qrCode(text);
  const size = rows.length + 8; // four light modules on every side
  return (
    <svg
      viewBox={`-4 -4 ${size} ${size}`}
      className="size-48 bg-white"
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR code for your authenticator app"
    >
      <path d={qrPath(rows)} fill="black" />
    </svg>
  );
}
