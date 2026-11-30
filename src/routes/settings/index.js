import {StatusCodes} from 'http-status-codes';
import {z} from 'zod';
import {
  describeTokenCheck,
  readApiSourceRanges,
  resolveCoolifyUrl,
  verifyToken,
} from '../../lib/coolify.js';
import {patchSettings, settings} from '../../lib/settings.js';

const TOKEN_FORM = 'pages/settings/token-form.njk';

const tokenBodySchema = z.object({
  apiToken: z.string().trim().max(4096).default(''),
});

async function hasToken() {
  return Boolean(await settings.get('coolify.apiToken'));
}

async function describeCoolifyUrl() {
  try {
    return {coolifyUrl: await resolveCoolifyUrl(), coolifyUrlError: null};
  } catch (error) {
    return {coolifyUrl: null, coolifyUrlError: error.message};
  }
}

export default async function settingsRoutes(fastify) {
  fastify.get('/', async (request, reply) => {
    const [isTokenSaved, coolify, apiSourceRanges] = await Promise.all([
      hasToken(),
      describeCoolifyUrl(),
      readApiSourceRanges().catch(() => []),
    ]);
    return reply.page('pages/settings/index.njk', {
      title: 'Settings',
      hasToken: isTokenSaved,
      apiSourceRanges,
      ...coolify,
    });
  });

  fastify.post(
    '/token',
    {schema: {body: tokenBodySchema}},
    async (request, reply) => {
      const {apiToken} = request.body;
      if (apiToken === '') {
        reply.toast('error', 'Paste a token first.');
      } else {
        await patchSettings({coolify: {apiToken}});
        reply.toast('success', 'Token saved.');
      }
      return reply.page(TOKEN_FORM, {hasToken: await hasToken()});
    },
  );

  fastify.post(
    '/token/test',
    {schema: {body: tokenBodySchema}},
    async (request, reply) => {
      const {apiToken} = request.body;
      try {
        const result = await verifyToken(
          apiToken === '' ? undefined : apiToken,
        );
        const problem = describeTokenCheck(result);
        reply.toast(
          problem ? 'error' : 'success',
          problem ?? 'Coolify accepted the token.',
        );
      } catch (error) {
        reply.toast('error', error.message);
      }
      return reply.code(StatusCodes.NO_CONTENT).send();
    },
  );
}
