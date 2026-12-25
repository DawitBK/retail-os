import { NextResponse, type NextRequest } from 'next/server';
import { callerHeaders } from '@/lib/client-ip';
import { apiPath } from '@/lib/safe-path';
import { ACCESS_COOKIE, API_URL } from '@/lib/session';
import { fetchWithRetry } from '@/lib/resilient-fetch';

/**
 * The only door from the browser to the API. It adds the bearer token from the httpOnly cookie, so
 * the token never reaches page JavaScript, and it forwards just the headers the API cares about.
 */
async function forward(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const path = apiPath((await ctx.params).path);
  if (path === null) return NextResponse.json({ title: 'Not found', status: 404 }, { status: 404 });
  const token = request.cookies.get(ACCESS_COOKIE)?.value;
  if (!token) return NextResponse.json({ title: 'Signed out', status: 401 }, { status: 401 });

  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    ...callerHeaders(request.headers),
  };
  const contentType = request.headers.get('content-type');
  if (contentType) headers['content-type'] = contentType;
  const idem = request.headers.get('idempotency-key');
  if (idem) headers['idempotency-key'] = idem;

  const hasBody = request.method !== 'GET' && request.method !== 'DELETE';
  let upstream: Response;
  let body: string | null;
  try {
    upstream = await fetchWithRetry(`${API_URL}/api/v1/${path}${request.nextUrl.search}`, {
      method: request.method,
      headers,
      body: hasBody ? await request.text() : undefined,
      cache: 'no-store',
    });
    body = upstream.status === 204 ? null : await upstream.text();
  } catch {
    // Too slow, or the connection broke: what the API did with it is not known.
    return NextResponse.json({ title: 'The server did not answer', status: 504 }, { status: 504 });
  }
  return new NextResponse(body, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}

export { forward as GET, forward as POST, forward as PATCH, forward as DELETE };
