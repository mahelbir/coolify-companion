import fp from 'fastify-plugin';
import {getReasonPhrase, StatusCodes} from 'http-status-codes';
import {toPublicError} from '../lib/public-error.js';

function sendError(reply, {statusCode, heading, message}) {
  reply.code(statusCode);
  if (reply.request.isSessionless) {
    return reply.send({error: getReasonPhrase(statusCode), message});
  }
  return reply.viewAsync('pages/error.njk', {
    statusCode,
    heading,
    message,
    isNavigable: true,
    csrfToken: '',
    cspNonce: reply.cspNonce?.script,
  });
}

export default fp(
  async function errorsPlugin(fastify) {
    fastify.setErrorHandler(async (error, request, reply) => {
      const {statusCode, isInternal, message} = toPublicError(error);
      if (isInternal) {
        request.log.error({err: error}, 'Request failed');
      }
      if (request.isHtmx) {
        return reply.code(statusCode).toast('error', message).send();
      }
      return sendError(reply, {
        statusCode,
        heading: getReasonPhrase(statusCode),
        message,
      });
    });

    fastify.setNotFoundHandler(async (request, reply) =>
      sendError(reply, {
        statusCode: StatusCodes.NOT_FOUND,
        heading: 'Page not found',
        message: 'There is nothing at this address.',
      }),
    );
  },
  {name: 'errors', dependencies: ['view']},
);
