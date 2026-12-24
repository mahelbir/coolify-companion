import {StatusCodes} from 'http-status-codes';

const SESSIONLESS = Object.freeze({isSessionless: true});

export const autoPrefix = '/.well-known';

export default async function wellKnownRoutes(fastify) {
  fastify.addHook('onRequest', fastify.requireMcp);

  function answerSignIn(request, reply) {
    reply.answerMcpSignIn();
  }

  async function answerResource(request) {
    return request.mcpAuthorization.resourceMetadata;
  }

  for (const url of [
    '/oauth-protected-resource',
    '/oauth-protected-resource/mcp',
  ]) {
    fastify.get(url, {config: SESSIONLESS}, answerResource);
  }

  for (const url of ['/oauth-authorization-server', '/openid-configuration']) {
    fastify.get(url, {config: SESSIONLESS}, answerSignIn);
  }

  fastify.get('/*', {config: SESSIONLESS}, async (request, reply) =>
    reply.code(StatusCodes.NOT_FOUND).send(),
  );
}
