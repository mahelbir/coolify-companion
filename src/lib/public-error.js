import {StatusCodes} from 'http-status-codes';

const INTERNAL_MESSAGE =
  'Something went wrong. The server log has the details.';

export function toPublicError(error) {
  const code = error.statusCode ?? StatusCodes.INTERNAL_SERVER_ERROR;
  const statusCode =
    code >= StatusCodes.BAD_REQUEST ? code : StatusCodes.INTERNAL_SERVER_ERROR;
  const isInternal = statusCode >= StatusCodes.INTERNAL_SERVER_ERROR;
  return {
    statusCode,
    isInternal,
    message: isInternal ? INTERNAL_MESSAGE : error.message,
  };
}
