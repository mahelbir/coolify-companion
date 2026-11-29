import fp from 'fastify-plugin';
import {getReasonPhrase, StatusCodes} from 'http-status-codes';

function toStatusCode(error) {
  const code = error.statusCode ?? StatusCodes.INTERNAL_SERVER_ERROR;
  return code >= StatusCodes.BAD_REQUEST
    ? code
    : StatusCodes.INTERNAL_SERVER_ERROR;
}

function toMessage(error, statusCode) {
  return statusCode < StatusCodes.INTERNAL_SERVER_ERROR
    ? error.message
    : 'Something went wrong. The server log has the details.';
}

export default fp(
  async function errorsPlugin(fastify) {
    fastify.setErrorHandler(async (error, request, reply) => {
      const statusCode = toStatusCode(error);
      if (statusCode >= StatusCodes.INTERNAL_SERVER_ERROR) {
        request.log.error({err: error}, 'Request failed');
      }
      const message = toMessage(error, statusCode);
      reply.code(statusCode);
      if (request.isHtmx) {
        return reply.toast('error', message).send();
      }
      return reply.viewAsync('pages/error.njk', {
        statusCode,
        heading: getReasonPhrase(statusCode),
        message,
        isNavigable: true,
        csrfToken: '',
        cspNonce: reply.cspNonce?.script,
      });
    });

    fastify.setNotFoundHandler(async (request, reply) => {
      reply.code(StatusCodes.NOT_FOUND);
      return reply.viewAsync('pages/error.njk', {
        statusCode: StatusCodes.NOT_FOUND,
        heading: 'Page not found',
        message: 'There is nothing at this address.',
        isNavigable: true,
        csrfToken: '',
        cspNonce: reply.cspNonce?.script,
      });
    });
  },
  {name: 'errors', dependencies: ['view']},
);
