import {describe, expect, it} from 'vitest';
import {
  DEFAULT_UFW_MANAGER_IMAGE,
  getEnvSchema,
  isStrongPassword,
} from '../../src/config/schema.js';

const COOLIFY_STYLE = 'q8ZrT3vLm0XbN7kWp2YdH5sJc9GfR1aU';

const parseEnv = env => getEnvSchema().safeParse({PORT: '8080', ...env});

describe('PORT', () => {
  it('reads the port from the environment', () => {
    expect(parseEnv({}).data.PORT).toBe(8080);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a number', 'web'],
  ])('stops the app when it is %s', (_, port) => {
    const result = parseEnv({PORT: port});
    expect(result.success).toBe(false);
    expect(result.error.issues[0]).toMatchObject({
      path: ['PORT'],
      message: 'Must be set to a port number',
    });
  });

  it.each(['0', '65536', '80.5'])('refuses %s', port => {
    expect(parseEnv({PORT: port}).success).toBe(false);
  });
});

describe('LOG_LEVEL', () => {
  it.each([
    ['missing', {}],
    ['empty', {LOG_LEVEL: ''}],
  ])('uses info when it is %s', (_, env) => {
    expect(parseEnv(env).data.LOG_LEVEL).toBe('info');
  });

  it('trims a level', () => {
    expect(parseEnv({LOG_LEVEL: ' debug\n'}).data.LOG_LEVEL).toBe('debug');
  });

  it('refuses an unknown level', () => {
    expect(parseEnv({LOG_LEVEL: 'loud'}).success).toBe(false);
  });
});

describe('SERVICE_PASSWORD_COMPANION', () => {
  const parse = password => parseEnv({SERVICE_PASSWORD_COMPANION: password});

  it('allows an empty value, which turns the login off', () => {
    expect(parse('').data.SERVICE_PASSWORD_COMPANION).toBe('');
    expect(parseEnv({}).data.SERVICE_PASSWORD_COMPANION).toBe('');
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

describe('UFW_MANAGER_IMAGE', () => {
  it.each([
    ['missing', {}],
    ['empty', {UFW_MANAGER_IMAGE: ''}],
  ])('uses the default image when it is %s', (_, env) => {
    expect(parseEnv(env).data.UFW_MANAGER_IMAGE).toBe(
      DEFAULT_UFW_MANAGER_IMAGE,
    );
  });

  it('keeps a configured image', () => {
    expect(
      parseEnv({UFW_MANAGER_IMAGE: ' GHCR.io/someone/ufw-manager '}).data
        .UFW_MANAGER_IMAGE,
    ).toBe('ghcr.io/someone/ufw-manager');
  });

  it('refuses a value that is not an image name', () => {
    expect(parseEnv({UFW_MANAGER_IMAGE: 'not an image'}).success).toBe(false);
  });
});
