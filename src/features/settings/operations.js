import {z} from 'zod';
import {
  describeTokenCheck,
  readApiSourceRanges,
  resolveCoolifyUrl,
  verifyToken,
} from '../../lib/coolify.js';
import {defineOperation, refuse, succeed} from '../../lib/operations.js';
import {patchSettings, settings} from '../../lib/settings.js';

const MAX_TOKEN_LENGTH = 4096;
const TOKEN_PATTERN = /^[!-~]*$/;

const apiTokenField = z
  .string({error: 'Paste a token first.'})
  .trim()
  .max(MAX_TOKEN_LENGTH, {
    error: `A token has at most ${MAX_TOKEN_LENGTH} characters.`,
  })
  .regex(TOKEN_PATTERN, {
    error:
      'A token has only letters, digits and symbols, without spaces or line breaks.',
  });

async function hasToken() {
  return Boolean(await settings.get('coolify.apiToken'));
}

export function createSettingsOperations(coolify) {
  async function describeCoolifyUrl() {
    try {
      return {
        coolifyUrl: await coolify.resolveCoolifyUrl(),
        coolifyUrlError: null,
      };
    } catch (error) {
      return {coolifyUrl: null, coolifyUrlError: error.message};
    }
  }

  return Object.freeze({
    get: defineOperation({
      name: 'settings_get',
      description:
        'Read whether a Coolify API token is saved, the Coolify address the panel calls and the address ranges Coolify has to allow.',
      input: z.strictObject({}),
      isReadOnly: true,
      run: async () => {
        const [isTokenSaved, coolifyAddress, apiSourceRanges] =
          await Promise.all([
            hasToken(),
            describeCoolifyUrl(),
            coolify.readApiSourceRanges().catch(() => []),
          ]);
        return succeed('', {
          hasToken: isTokenSaved,
          apiSourceRanges,
          ...coolifyAddress,
        });
      },
    }),

    tokenSave: defineOperation({
      name: 'settings_token_save',
      description:
        'Save the Coolify API token the panel deploys with. It replaces the saved one.',
      input: z.strictObject({apiToken: apiTokenField}),
      run: async ({apiToken}) => {
        if (apiToken === '') {
          return refuse('Paste a token first.', {hasToken: await hasToken()});
        }
        await patchSettings({coolify: {apiToken}});
        return succeed('Token saved.', {hasToken: await hasToken()});
      },
    }),

    tokenTest: defineOperation({
      name: 'settings_token_test',
      description:
        'Ask Coolify whether it accepts the given API token, or the saved one when none is given.',
      input: z.strictObject({apiToken: apiTokenField.default('')}),
      run: async ({apiToken}) => {
        try {
          const problem = describeTokenCheck(
            await coolify.verifyToken(apiToken === '' ? undefined : apiToken),
          );
          return problem
            ? refuse(problem)
            : succeed('Coolify accepted the token.');
        } catch (error) {
          return refuse(error.message);
        }
      },
    }),
  });
}

export const settingsOperations = createSettingsOperations({
  readApiSourceRanges,
  resolveCoolifyUrl,
  verifyToken,
});
