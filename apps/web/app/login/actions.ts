'use server';

import { cookies, headers } from 'next/headers';
import { callerHeaders } from '@/lib/client-ip';
import { redirect } from 'next/navigation';
import { safeNext } from '@/lib/safe-path';
import {
  API_URL,
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  accessCookie,
  clearedCookie,
  refreshCookie,
  type TokenPair,
} from '@/lib/session';

export interface LoginState {
  error?: string;
}

export async function login(_prev: LoginState, form: FormData): Promise<LoginState> {
  const email = String(form.get('email') ?? '').trim();
  const password = String(form.get('password') ?? '');
  if (!email || !password) return { error: 'Enter your email and password.' };

  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...callerHeaders(await headers()) },
      body: JSON.stringify({ email, password }),
      cache: 'no-store',
    });
  } catch {
    return { error: 'The server cannot be reached. Try again in a moment.' };
  }
  if (res.status === 401) return { error: 'That email and password do not match.' };
  if (res.status === 403) {
    const problem = (await res.json().catch(() => ({}))) as { title?: string; detail?: string };
    return { error: `${problem.title ?? 'You cannot sign in'}. ${problem.detail ?? ''}`.trim() };
  }
  if (res.status === 429) return { error: 'Too many attempts. Wait a minute and try again.' };
  if (!res.ok) return { error: 'Sign-in failed. Try again.' };

  const tokens = (await res.json()) as TokenPair;
  const jar = await cookies();
  jar.set(accessCookie(tokens));
  jar.set(refreshCookie(tokens));
  redirect(safeNext(String(form.get('next') ?? '')));
}

export async function logout(): Promise<void> {
  const jar = await cookies();
  const refreshToken = jar.get(REFRESH_COOKIE)?.value;
  if (refreshToken) {
    // Best effort: the API revokes the whole token family.
    await fetch(`${API_URL}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...callerHeaders(await headers()) },
      body: JSON.stringify({ refreshToken }),
      cache: 'no-store',
    }).catch(() => undefined);
  }
  jar.set(clearedCookie(ACCESS_COOKIE));
  jar.set(clearedCookie(REFRESH_COOKIE));
  redirect('/login');
}
