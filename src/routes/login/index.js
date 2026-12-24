import {StatusCodes} from 'http-status-codes';
import {z} from 'zod';
import {toSafeNextPath} from '../../lib/session.js';

const MAX_PASSWORD_LENGTH = 2048;
const MAX_NEXT_LENGTH = 8192;

const nextField = z.string().max(MAX_NEXT_LENGTH).optional().catch(undefined);

const loginQuerySchema = z.object({next: nextField});

const loginBodySchema = z.object({
  password: z.string().max(MAX_PASSWORD_LENGTH).catch(''),
  next: nextField,
});

function renderLogin(reply, {next, error = ''}) {
  return reply.viewAsync('pages/login.njk', {
    title: 'Log in',
    next: toSafeNextPath(next),
    error,
    csrfToken: reply.generateCsrf(),
    cspNonce: reply.cspNonce?.script,
  });
}

export default async function loginRoutes(fastify) {
  fastify.get(
    '/',
    {schema: {querystring: loginQuerySchema}},
    async (request, reply) => {
      if (!fastify.isLoginRequired || request.isSignedIn) {
        return reply.redirect(toSafeNextPath(request.query.next));
      }
      return renderLogin(reply, {next: request.query.next});
    },
  );

  fastify.post(
    '/',
    {schema: {body: loginBodySchema}},
    async (request, reply) => {
      const {password, next} = request.body;
      if (!fastify.isLoginRequired) {
        return reply.redirect(toSafeNextPath(next));
      }
      if (!fastify.isPasswordMatch(password)) {
        reply.code(StatusCodes.UNAUTHORIZED);
        return renderLogin(reply, {next, error: 'Wrong password.'});
      }
      return reply.signIn().redirect(toSafeNextPath(next));
    },
  );
}
