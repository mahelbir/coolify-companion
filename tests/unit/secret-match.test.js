import {describe, expect, it} from 'vitest';
import {isSecretMatch} from '../../src/lib/secret-match.js';

describe('isSecretMatch', () => {
  it('matches only the same secret', () => {
    expect(isSecretMatch('secret', 'secret')).toBe(true);
    expect(isSecretMatch('Secret', 'secret')).toBe(false);
    expect(isSecretMatch('', 'secret')).toBe(false);
    expect(isSecretMatch(undefined, 'secret')).toBe(false);
  });
});
