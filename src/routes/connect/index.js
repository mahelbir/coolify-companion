import {z} from 'zod';

const PAGE = 'pages/connect/index.njk';
const ANSWER_VIEW = 'pages/connect/answer.njk';

const approvalBodySchema = z.object({isAllowed: z.stringbool()});

export default async function connectRoutes(fastify) {
  fastify.addHook('onRequest', fastify.requireMcp);

  function answerSignIn(request, reply) {
    reply.answerMcpSignIn();
  }

  fastify.get('/', answerSignIn);
  fastify.get('/:uid', answerSignIn);

  fastify.get('/approve/:uid', async (request, reply) => {
    const accessRequest = await request.mcpAuthorization.readRequest(
      request.raw,
      reply.raw,
    );
    return reply.viewAsync(PAGE, {
      title: 'Allow access',
      ...accessRequest,
      csrfToken: reply.generateCsrf(),
      cspNonce: reply.cspNonce?.script,
    });
  });

  fastify.post(
    '/approve/:uid',
    {schema: {body: approvalBodySchema}},
    async (request, reply) => {
      const {approve, deny} = request.mcpAuthorization;
      const {isAllowed} = request.body;
      const answer = isAllowed ? approve : deny;
      return reply.viewAsync(ANSWER_VIEW, {
        isAllowed,
        nextUrl: await answer(request.raw, reply.raw),
      });
    },
  );
}
