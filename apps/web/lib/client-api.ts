'use client';

export interface CallResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  message?: string;
  fieldErrors?: Record<string, string>;
  /** The API's list of problems, in order and unmerged (a file import can report hundreds of rows). */
  errors?: { path: string; message: string }[];
}

/**
 * What was sent and never answered, with the key it was sent under. Sending exactly the same again uses that key
 * again, and the API answers with what it recorded the first time instead of recording it twice.
 */
const unanswered = new Map<string, { key: string; until: number }>();
/** Later than this, the same thing again is meant as a second one. */
const REMEMBER_MS = 10 * 60_000;

function keyFor(request: string): string {
  const known = unanswered.get(request);
  if (known && known.until > Date.now()) return known.key;
  const key = crypto.randomUUID();
  unanswered.set(request, { key, until: Date.now() + REMEMBER_MS });
  return key;
}

const NO_ANSWER = 'The server did not answer. Check the connection and try again.';
const NOT_TWICE = ' Send exactly the same again: an entry in the books is recorded only once.';

/** Forms that carry a password. They record nothing twice, and what they send is not kept, not even here. */
const PRIVATE = /^\/(me|staff)\b/;

/** Browser call to the API through the web server's /bff route; it adds the token. */
export async function call<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<CallResult<T>> {
  const sent = body === undefined ? undefined : JSON.stringify(body);
  const request = method === 'POST' && !PRIVATE.test(path) ? `${path} ${sent}` : null;
  const unknown = NO_ANSWER + (request ? NOT_TWICE : '');
  let res: Response;
  try {
    res = await fetch(`/bff${path}`, {
      method,
      headers: {
        ...(sent === undefined ? {} : { 'content-type': 'application/json' }),
        ...(request ? { 'idempotency-key': keyFor(request) } : {}),
      },
      body: sent,
    });
  } catch {
    return { ok: false, status: 0, message: unknown };
  }
  if (res.status === 401) {
    window.location.href = '/login';
    return { ok: false, status: 401, message: 'Signed out' };
  }
  // From 500 up, and while the first one is still at work, it is not certain that nothing was recorded.
  if (request && res.status < 500 && res.status !== 409) unanswered.delete(request);
  const json = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (res.ok) return { ok: true, status: res.status, data: json as T };
  const problem = (json ?? {}) as {
    title?: string;
    detail?: string;
    code?: string;
    errors?: { path?: string; message?: string }[];
  };
  // The gateway or the web server gave up waiting, so what the API did is not known.
  if (res.status >= 502 && !problem.code) {
    return { ok: false, status: res.status, message: unknown };
  }
  if (problem.code === 'setup-required') {
    window.location.href = '/setup';
    return { ok: false, status: res.status, message: problem.detail };
  }
  const fieldErrors: Record<string, string> = {};
  const errors: { path: string; message: string }[] = [];
  for (const e of problem.errors ?? []) {
    if (e.path && e.message) fieldErrors[e.path] = e.message;
    if (e.message) errors.push({ path: e.path ?? '', message: e.message });
  }
  return {
    ok: false,
    status: res.status,
    message: problem.detail ?? problem.title ?? `Request failed (${res.status})`,
    fieldErrors,
    errors,
  };
}
