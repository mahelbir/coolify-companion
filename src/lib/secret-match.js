import {createHash, timingSafeEqual} from 'node:crypto';

function digest(text) {
  return createHash('sha256').update(text).digest();
}

export function isSecretMatch(input, secret) {
  return timingSafeEqual(digest(String(input ?? '')), digest(secret));
}
