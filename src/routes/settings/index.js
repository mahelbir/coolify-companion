import {settingsOperations} from '../../features/settings/operations.js';
import {
  postOperation,
  readOperation,
  sendEmpty,
} from '../../lib/operation-routes.js';
import {OutcomeStatus} from '../../lib/operations.js';

const PAGE = 'pages/settings/index.njk';
const TOKEN_FORM = 'pages/settings/token-form.njk';

export default async function settingsRoutes(fastify) {
  fastify.get('/', async (request, reply) =>
    reply.page(PAGE, {
      title: 'Settings',
      ...(await readOperation(settingsOperations.get)),
    }),
  );

  postOperation(fastify, '/token', settingsOperations.tokenSave, {
    respond: context =>
      context.outcome.status === OutcomeStatus.INVALID
        ? sendEmpty(context)
        : context.reply.page(TOKEN_FORM, context.outcome.details),
  });

  postOperation(fastify, '/token/test', settingsOperations.tokenTest);
}
