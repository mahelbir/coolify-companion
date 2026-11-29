import {describe, expect, it} from 'vitest';
import {getEnvSchema, isStrongPassword} from '../../src/config/schema.js';

const COOLIFY_STYLE = 'q8ZrT3vLm0XbN7kWp2YdH5sJc9GfR1aU';

describe('SERVICE_PASSWORD_COMPANION', () => {
  const parse = password =>
    getEnvSchema().safeParse({SERVICE_PASSWORD_COMPANION: password});

  it('allows an empty value, which turns the login off', () => {
    expect(parse('').success).toBe(true);
    expect(getEnvSchema().parse({}).SERVICE_PASSWORD_COMPANION).toBe('');
  });

  it.each([
    ['mixed case', COOLIFY_STYLE],
    ['one letter case', COOLIFY_STYLE.toLowerCase()],
  ])('accepts a password like the one Coolify generates, %s', (_, value) => {
    expect(isStrongPassword(value)).toBe(true);
    expect(parse(value).success).toBe(true);
  });

  it.each([
    ['too short', COOLIFY_STYLE.slice(0, -1)],
    ['no letter', '12345678901234567890123456789012'],
    ['no digit', 'qZrTvLmXbNkWpYdHsJcGfRaUeVtBnMxQ'],
    ['few different characters', 'Aa1Aa1Aa1Aa1Aa1Aa1Aa1Aa1Aa1Aa1Aa1Aa1'],
    ['a repeated word', 'password1password1password1password1'],
  ])('refuses a password with %s', (_, password) => {
    expect(isStrongPassword(password)).toBe(false);
    const result = parse(password);
    expect(result.success).toBe(false);
    expect(result.error.issues[0].message).toContain('32 characters');
  });
});
