/**
 * What a page may load and run. Every page gets a new nonce, and only scripts that carry it run (and what those
 * load themselves), so text that somehow ends up in a page as a script does nothing. Next.js reads the
 * nonce from this header on the request and puts it on its own scripts.
 */
export function contentSecurityPolicy(nonce: string, dev = false): string {
  return [
    "default-src 'self'",
    // The development server compiles in the browser and needs eval; a production build does not.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self'${dev ? " 'unsafe-inline'" : ` 'nonce-${nonce}'`}`,
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');
}
