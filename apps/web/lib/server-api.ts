import 'server-only';
import { cookies, headers } from 'next/headers';
import { callerHeaders } from './client-ip';
import { redirect } from 'next/navigation';
import { fetchWithRetry } from './resilient-fetch';
import { ACCESS_COOKIE, API_URL } from './session';

export interface Problem {
  title?: string;
  detail?: string;
  code?: string;
  status?: number;
  errors?: { path?: string; message?: string }[];
}

/** The API's word for: this person has something to do first, and /setup is where. */
export const SETUP_REQUIRED = 'setup-required';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem,
  ) {
    super(problem.detail ?? problem.title ?? `Request failed (${status})`);
  }
}

/** Server-side call to the Retail OS API as the signed-in person. */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) redirect('/login');
  const res = await fetchWithRetry(`${API_URL}/api/v1${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      ...callerHeaders(await headers()),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
  });
  if (res.status === 401) redirect('/login');
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as Problem;
    if (problem.code === SETUP_REQUIRED) redirect('/setup');
    throw new ApiError(res.status, problem);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Like api(), but a 403 or 404 becomes null so a page can say "not allowed" instead of crashing. */
export async function apiOrNull<T>(path: string): Promise<T | null> {
  try {
    return await api<T>(path);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null;
    throw e;
  }
}

export type Safe<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/**
 * Like api(), but any refusal from the API (403, 404, 422, 500 ...) comes back as a message the page
 * can show instead of an error page. A missing session still redirects to the login page.
 */
export async function apiSafe<T>(path: string): Promise<Safe<T>> {
  try {
    return { ok: true, data: await api<T>(path) };
  } catch (e) {
    if (e instanceof ApiError) return { ok: false, status: e.status, message: e.message };
    throw e;
  }
}

export function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * Every row of a paged list. The API caps a page at 100, and a form that offers products must offer all of them,
 * so this keeps asking until the reported total has been read.
 */
export async function allPages<T>(path: string): Promise<T[]> {
  const items: T[] = [];
  const joiner = path.includes('?') ? '&' : '?';
  for (;;) {
    const page = await api<{ items: T[]; page: { total: number } }>(
      `${path}${joiner}limit=100&offset=${items.length}`,
    );
    items.push(...page.items);
    if (page.items.length === 0 || items.length >= page.page.total) return items;
  }
}
