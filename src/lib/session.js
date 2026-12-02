import {createHash, createHmac, timingSafeEqual} from 'node:crypto';
import ms from 'ms';

export const SESSION_MAX_AGE_MS = ms('30d');
const COOKIE_SCOPE_LENGTH = 8;
const SAFE_NEXT_PATH = /^\/(?![/\\])/;
const NEXT_PATH_BASE = 'http://local';

export function toCookieNames(cookieKey) {
  const scope = createHmac('sha256', cookieKey)
    .update('cookie-names')
    .digest('hex')
    .slice(0, COOKIE_SCOPE_LENGTH);
  return Object.freeze({
    session: `companion_session_${scope}`,
    csrf: `companion_csrf_${scope}`,
  });
}

function digest(value) {
  return createHash('sha256').update(value).digest();
}

export function isPasswordMatch(input, password) {
  return timingSafeEqual(digest(String(input ?? '')), digest(password));
}

export function toPasswordTag(password, key) {
  return createHmac('sha256', key).update(password).digest('base64url');
}

export function createSessionValue(passwordTag, now = Date.now()) {
  return `${now + SESSION_MAX_AGE_MS}.${passwordTag}`;
}

export function isSessionValid(value, passwordTag, now = Date.now()) {
  const [expiresAt, tag, ...rest] = String(value ?? '').split('.');
  return (
    rest.length === 0 &&
    tag === passwordTag &&
    /^\d+$/.test(expiresAt) &&
    Number(expiresAt) > now
  );
}

export function toSafeNextPath(next) {
  if (typeof next !== 'string' || !SAFE_NEXT_PATH.test(next)) {
    return '/';
  }
  const url = new URL(next, NEXT_PATH_BASE);
  const nextPath = `${url.pathname}${url.search}${url.hash}`;
  return url.origin === NEXT_PATH_BASE && SAFE_NEXT_PATH.test(nextPath)
    ? nextPath
    : '/';
}
