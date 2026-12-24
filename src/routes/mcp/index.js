import {
  bearerAuthChallengeResponse,
  getOAuthProtectedResourceMetadataUrl,
  OAuthError,
  verifyBearerToken,
} from '@modelcontextprotocol/server';
import {StatusCodes} from 'http-status-codes';

const SESSIONLESS = Object.freeze({isSessionless: true});

function toWebRequest(request, endpoint) {
  return new Request(new URL(request.url, endpoint), {
    method: request.method,
    headers: request.headers,
  });
}

async function requireAccessToken(request, reply) {
  const {accessScope, endpoint, verifyAccessToken} = request.mcpAuthorization;
  const options = {
    verifier: {verifyAccessToken},
    requiredScopes: [accessScope],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(
      new URL(endpoint),
    ),
    expectedResource: endpoint,
  };
  try {
    request.mcpAccess = await verifyBearerToken(
      request.headers.authorization,
      options,
    );
  } catch (error) {
    if (error instanceof OAuthError) {
      return reply.send(bearerAuthChallengeResponse(error, options));
    }
    throw error;
  }
}

async function signInRoutes(fastify) {
  fastify.removeAllContentTypeParsers();
  fastify.addContentTypeParser('*', (request, payload, done) => done(null));

  function answerSignIn(request, reply) {
    reply.answerMcpSignIn();
  }

  fastify.post('/token', {config: SESSIONLESS}, answerSignIn);
  fastify.post('/register', {config: SESSIONLESS}, answerSignIn);
  fastify.post('/revoke', {config: SESSIONLESS}, answerSignIn);
  fastify.get('/jwks', {config: SESSIONLESS}, answerSignIn);
}

export default async function mcpRoutes(fastify) {
  fastify.addHook('onRequest', fastify.requireMcp);
  fastify.decorateRequest('mcpAccess', null);

  fastify.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/',
    config: SESSIONLESS,
    onRequest: requireAccessToken,
    handler: async (request, reply) => {
      if (request.method !== 'POST') {
        return reply
          .code(StatusCodes.METHOD_NOT_ALLOWED)
          .header('allow', 'POST')
          .send();
      }
      const {endpoint} = request.mcpAuthorization;
      return reply.send(
        await fastify.mcpTools.fetch(toWebRequest(request, endpoint), {
          parsedBody: request.body,
          authInfo: request.mcpAccess,
        }),
      );
    },
  });

  await fastify.register(signInRoutes);
}
