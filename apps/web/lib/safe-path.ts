/**
 * Where to go after signing in, when the address came from a link. Only a page of this app: a
 * browser reads `//host`, `/\host` and `/<tab>/host` as another site, and a sign-in page that sends people
 * there is what a phishing mail needs.
 */
export function safeNext(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/')) return '/';
  // eslint-disable-next-line no-control-regex
  if (next.startsWith('//') || /[\\\u0000-\u001f]/.test(next)) return '/';
  return next;
}

/** The API path for what follows /bff/, or null when a part of it would climb out of /api/v1. */
export function apiPath(segments: string[]): string | null {
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return segments.map(encodeURIComponent).join('/');
}
