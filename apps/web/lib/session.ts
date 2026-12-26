/**
 * The browser never holds a token it can read: both tokens live in httpOnly cookies that only the
 * web server touches, and every API call goes through the server (pages) or the /bff route (client
 * components).
 */

/**
 * In production every cookie is `Secure`, and the `__Host-` prefix makes the browser refuse one of that name
 * that was set over plain http, by another host of the same domain, or for part of the site. Development
 * runs on http, where the prefix is not allowed.
 */
const SECURE = process.env.NODE_ENV === 'production';
const cookieName = (name: string) => (SECURE ? `__Host-${name}` : name);

export const ACCESS_COOKIE = cookieName('ros_access');
export const REFRESH_COOKIE = cookieName('ros_refresh');
/** Holds one single sign-on attempt, for ten minutes at most. */
export const SSO_COOKIE = cookieName('ros_sso');

/** On a computer that is a shared till: who signs in there is signed out sooner. */
export const TILL_COOKIE = cookieName('ros_till');

export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:3000';

/** Refresh tokens are rotated by the API; the cookie only has to outlive the API's own limit. */
const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 14;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: SECURE,
    path: '/',
    maxAge,
  };
}

export function accessCookie(tokens: TokenPair) {
  // Expire the cookie a little early so the proxy refreshes before the API starts answering 401.
  return {
    name: ACCESS_COOKIE,
    value: tokens.accessToken,
    ...cookieOptions(Math.max(tokens.expiresIn - 15, 1)),
  };
}

export function refreshCookie(tokens: TokenPair) {
  return {
    name: REFRESH_COOKIE,
    value: tokens.refreshToken,
    ...cookieOptions(REFRESH_MAX_AGE_SECONDS),
  };
}

/** A cookie the browser is told to drop. It must repeat the attributes, or a `__Host-` cookie is not dropped. */
export const clearedCookie = (name: string) => ({ name, value: '', ...cookieOptions(0) });
