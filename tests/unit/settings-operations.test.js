import {beforeEach, describe, expect, it} from 'vitest';
import {createSettingsOperations} from '../../src/features/settings/operations.js';
import {OutcomeStatus} from '../../src/lib/operations.js';
import {patchSettings, settings} from '../../src/lib/settings.js';

const SAVED_TOKEN = '1|saved-token';

function createFakes({tokenCheck = {isValid: true, status: 400}} = {}) {
  const verifiedTokens = [];
  const operations = createSettingsOperations({
    resolveCoolifyUrl: async () => {
      throw new Error('Coolify was not found.');
    },
    readApiSourceRanges: async () => ['10.0.1.0/24'],
    verifyToken: async token => {
      verifiedTokens.push(token);
      return tokenCheck;
    },
  });
  return {operations, verifiedTokens};
}

beforeEach(async () => {
  await patchSettings({coolify: {apiToken: SAVED_TOKEN}});
});

describe('settings_get', () => {
  it('says that a token is saved without showing it', async () => {
    const {operations} = createFakes();
    const outcome = await operations.get.execute();
    expect(outcome.details).toEqual({
      hasToken: true,
      apiSourceRanges: ['10.0.1.0/24'],
      coolifyUrl: null,
      coolifyUrlError: 'Coolify was not found.',
    });
    expect(JSON.stringify(outcome)).not.toContain(SAVED_TOKEN);
  });
});

describe('settings_token_save', () => {
  it('replaces the saved token', async () => {
    const {operations} = createFakes();
    const outcome = await operations.tokenSave.execute({apiToken: ' 2|new '});
    expect(outcome).toEqual({
      status: OutcomeStatus.SUCCESS,
      message: 'Token saved.',
      details: {hasToken: true},
    });
    expect(await settings.get('coolify.apiToken')).toBe('2|new');
  });

  it('keeps the saved token when the new one is empty', async () => {
    const {operations} = createFakes();
    const outcome = await operations.tokenSave.execute({apiToken: '  '});
    expect(outcome).toEqual({
      status: OutcomeStatus.REFUSED,
      message: 'Paste a token first.',
      details: {hasToken: true},
    });
    expect(await settings.get('coolify.apiToken')).toBe(SAVED_TOKEN);
  });
});

describe('a token that cannot be sent', () => {
  it('is refused without showing up in the message', async () => {
    const {operations, verifiedTokens} = createFakes();
    for (const operation of [operations.tokenSave, operations.tokenTest]) {
      const outcome = await operation.execute({apiToken: '1|se\ncret'});
      expect(outcome.status).toBe(OutcomeStatus.INVALID);
      expect(outcome.message).toContain('without spaces or line breaks');
      expect(outcome.message).not.toContain('cret');
    }
    expect(verifiedTokens).toEqual([]);
    expect(await settings.get('coolify.apiToken')).toBe(SAVED_TOKEN);
  });
});

describe('settings_token_test', () => {
  it('tests the given token, and the saved one when none is given', async () => {
    const {operations, verifiedTokens} = createFakes();
    expect(
      await operations.tokenTest.execute({apiToken: '2|other'}),
    ).toMatchObject({
      status: OutcomeStatus.SUCCESS,
      message: 'Coolify accepted the token.',
    });
    await operations.tokenTest.execute();
    expect(verifiedTokens).toEqual(['2|other', undefined]);
  });

  it('refuses a token Coolify rejects', async () => {
    const {operations} = createFakes({
      tokenCheck: {isValid: false, status: 401},
    });
    expect(await operations.tokenTest.execute()).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message: 'Coolify rejected the API token.',
    });
  });
});
