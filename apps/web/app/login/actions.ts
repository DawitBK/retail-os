'use server';

import { cookies, headers } from 'next/headers';
import { callerHeaders } from '@/lib/client-ip';
import { redirect } from 'next/navigation';
import { safeNext } from '@/lib/safe-path';
import {
  API_URL,
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  TILL_COOKIE,
  accessCookie,
  clearedCookie,
  cookieOptions,
  refreshCookie,
  type TokenPair,
} from '@/lib/session';

export interface LoginState {
  error?: string;
  /** The password was right; it comes back with the one-time code. On its own it opens nothing. */
  challenge?: string;
}

const UNREACHABLE = 'The server cannot be reached. Try again in a moment.';

async function send(path: string, body: unknown): Promise<Response | null> {
  try {
    return await fetch(`${API_URL}/api/v1/auth/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...callerHeaders(await headers()) },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    return null;
  }
}

async function openSession(tokens: TokenPair, form: FormData): Promise<never> {
  const jar = await cookies();
  jar.set(accessCookie(tokens));
  jar.set(refreshCookie(tokens));
  redirect(safeNext(String(form.get('next') ?? '')));
}

/** One form, two steps: the second one carries the challenge that the first was answered with. */
export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  return form.has('challenge') ? enterCode(form) : enterPassword(form);
}

async function enterPassword(form: FormData): Promise<LoginState> {
  const email = String(form.get('email') ?? '').trim();
  const password = String(form.get('password') ?? '');
  if (!email || !password) return { error: 'Enter your email and password.' };

  const till = (await cookies()).has(TILL_COOKIE);
  const res = await send('login', { email, password, till });
  if (!res) return { error: UNREACHABLE };
  if (res.status === 401) return { error: 'That email and password do not match.' };
  if (res.status === 403) {
    const problem = (await res.json().catch(() => ({}))) as { title?: string; detail?: string };
    return { error: `${problem.title ?? 'You cannot sign in'}. ${problem.detail ?? ''}`.trim() };
  }
  if (res.status === 429) return { error: 'Too many attempts. Wait a minute and try again.' };
  if (!res.ok) return { error: 'Sign-in failed. Try again.' };

  const result = (await res.json()) as TokenPair | { challenge: string };
  if ('challenge' in result) return { challenge: result.challenge };
  return openSession(result, form);
}

/** The second step, for someone with one-time codes. */
async function enterCode(form: FormData): Promise<LoginState> {
  const challenge = String(form.get('challenge') ?? '');
  const code = String(form.get('code') ?? '').trim();
  if (!code) return { challenge, error: 'Enter the code.' };

  const res = await send('second-factor', { challenge, code });
  if (!res) return { challenge, error: UNREACHABLE };
  if (res.ok) return openSession((await res.json()) as TokenPair, form);
  if (res.status === 429) {
    return { challenge, error: 'Too many attempts. Wait a while and try again.' };
  }
  const problem = (await res.json().catch(() => ({}))) as { code?: string; detail?: string };
  // Back to the password.
  if (problem.code === 'challenge-expired') return { error: problem.detail };
  if (res.status === 400) return { challenge, error: 'That is not a code.' };
  return { challenge, error: problem.detail ?? 'Sign-in failed. Try again.' };
}

export async function logout(): Promise<void> {
  const jar = await cookies();
  const refreshToken = jar.get(REFRESH_COOKIE)?.value;
  if (refreshToken) {
    // Best effort: the API revokes the whole token family.
    await send('logout', { refreshToken });
  }
  jar.set(clearedCookie(ACCESS_COOKIE));
  jar.set(clearedCookie(REFRESH_COOKIE));
  redirect('/login');
}

/** Whether this computer is a shared till. It belongs to the computer, so it is kept there and also holds for single sign-on. */
export async function setTill(shared: boolean): Promise<void> {
  const year = 365 * 24 * 60 * 60;
  (await cookies()).set(
    shared ? { name: TILL_COOKIE, value: '1', ...cookieOptions(year) } : clearedCookie(TILL_COOKIE),
  );
}
