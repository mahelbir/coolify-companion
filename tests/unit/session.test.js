import {describe, expect, it} from 'vitest';
import {
  createSessionValue,
  isPasswordMatch,
  isSessionValid,
  SESSION_MAX_AGE_MS,
  toCookieNames,
  toPasswordTag,
  toSafeNextPath,
} from '../../src/lib/session.js';

describe('toCookieNames', () => {
  it('gives each panel its own cookie names', () => {
    const names = toCookieNames('first-key');
    expect(names.session).toMatch(/^companion_session_[0-9a-f]{8}$/);
    expect(names.csrf).toMatch(/^companion_csrf_[0-9a-f]{8}$/);
    expect(toCookieNames('first-key')).toEqual(names);
    expect(toCookieNames('second-key').session).not.toBe(names.session);
  });
});

describe('isPasswordMatch', () => {
  it('matches only the same password', () => {
    expect(isPasswordMatch('secret', 'secret')).toBe(true);
    expect(isPasswordMatch('Secret', 'secret')).toBe(false);
    expect(isPasswordMatch('', 'secret')).toBe(false);
    expect(isPasswordMatch(undefined, 'secret')).toBe(false);
  });
});

describe('session value', () => {
  const tag = toPasswordTag('password', 'key');
  const now = 1_700_000_000_000;

  it('is valid until it expires', () => {
    const value = createSessionValue(tag, now);
    expect(isSessionValid(value, tag, now)).toBe(true);
    expect(isSessionValid(value, tag, now + SESSION_MAX_AGE_MS - 1)).toBe(true);
    expect(isSessionValid(value, tag, now + SESSION_MAX_AGE_MS)).toBe(false);
  });

  it('stops being valid when the password changes', () => {
    const value = createSessionValue(tag, now);
    expect(isSessionValid(value, toPasswordTag('other', 'key'), now)).toBe(
      false,
    );
  });

  it('ties the tag to the key', () => {
    expect(toPasswordTag('password', 'other-key')).not.toBe(tag);
  });

  it.each(['', 'abc', `${now}`, `x.${tag}`, `${now + 1}.${tag}.extra`])(
    'rejects %s',
    value => {
      expect(isSessionValid(value, tag, now)).toBe(false);
    },
  );
});

describe('toSafeNextPath', () => {
  it.each([
    ['/settings', '/settings'],
    ['/updates?page=2', '/updates?page=2'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['https://evil.example', '/'],
    [undefined, '/'],
    ['/backups?q=şifre', '/backups?q=%C5%9Fifre'],
    ['/yedek/İş', '/yedek/%C4%B0%C5%9F'],
    ['/backups?q=%C5%9Fifre', '/backups?q=%C5%9Fifre'],
    ['/.//evil.example', '/'],
    ['/\t/evil.example/settings', '/'],
  ])('turns %s into %s', (next, expected) => {
    expect(toSafeNextPath(next)).toBe(expected);
  });
});
