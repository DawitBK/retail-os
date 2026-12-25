import type { NextConfig } from 'next';
import path from 'node:path';

const config: NextConfig = {
  // The workspace has more than one lockfile on some machines; pin the root so tracing stays inside the repo.
  turbopack: { root: path.resolve(import.meta.dirname, '../..') },
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          {
            key: 'Content-Security-Policy',
            value: "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
          },
          // Browsers ignore this on plain http, so development is not affected.
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default config;
