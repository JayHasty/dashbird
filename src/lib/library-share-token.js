/**
 * Share-only credential for the installed Library app on the phone.
 *
 * The Android share target runs in Chrome, and its background upload can arrive
 * without the trusted-device login cookie. A signed token, issued only to an
 * already authenticated Library page and kept in that app's IndexedDB, lets
 * POST /library/share through. It does not open any other route.
 */
import crypto from 'node:crypto';
import { isTrustedDeviceAuthEnabled } from './trusted-device-auth.js';

export const LIBRARY_SHARE_TOKEN_HEADER = 'x-dashbird-share-token';
const TOKEN_VERSION = 'share1';
const TOKEN_DAYS = 365;

function shareSecret() {
  return String(process.env.DASHBOARD_TRUSTED_DEVICE_SECRET || '').trim();
}

function sign(expSec) {
  return crypto
    .createHmac('sha256', shareSecret())
    .update(`${TOKEN_VERSION}.${expSec}`)
    .digest('base64url');
}

/** @returns {string} empty when cloud auth is off or the signing secret is missing */
export function issueLibraryShareToken() {
  if (!isTrustedDeviceAuthEnabled() || !shareSecret()) return '';
  const exp = Math.floor(Date.now() / 1000) + TOKEN_DAYS * 24 * 60 * 60;
  return `${TOKEN_VERSION}.${exp}.${sign(exp)}`;
}

/** @param {unknown} token */
export function verifyLibraryShareToken(token) {
  if (!isTrustedDeviceAuthEnabled() || !shareSecret()) return false;
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) return false;
  const [version, expRaw, sig] = parts;
  if (version !== TOKEN_VERSION) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  const expected = sign(exp);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * The service worker script is public so Chrome can update it even when the
 * share target has no login cookie. It contains no library data and no token.
 * @param {string} method
 * @param {string} path
 */
export function isLibraryServiceWorkerRequest(method, path) {
  const m = String(method || '').toUpperCase();
  const p = String(path || '').split('?')[0];
  return (m === 'GET' || m === 'HEAD') && p === '/library/sw.js';
}

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} token
 */
export function isAuthorizedLibraryShareRequest(method, path, token) {
  const m = String(method || '').toUpperCase();
  const p = String(path || '').split('?')[0];
  return m === 'POST' && p === '/library/share' && verifyLibraryShareToken(token);
}
