import {partition, pick} from 'es-toolkit';
import {StatusCodes} from 'http-status-codes';
import {OutcomeStatus} from './operations.js';

function toStatusCode({status}) {
  return status === OutcomeStatus.INVALID
    ? StatusCodes.BAD_REQUEST
    : StatusCodes.NO_CONTENT;
}

export function sendEmpty({reply, outcome}) {
  return reply.code(toStatusCode(outcome)).send();
}

export function postOperation(
  fastify,
  url,
  operation,
  {
    toInput = form => pick(form, Object.keys(operation.input.shape)),
    respond = sendEmpty,
  } = {},
) {
  fastify.post(
    url,
    {config: {operationName: operation.name}},
    async (request, reply) => {
      const outcome = await operation.execute(
        toInput(request.body ?? {}, request, reply),
      );
      if (outcome.message !== '') {
        const isSuccess = outcome.status === OutcomeStatus.SUCCESS;
        reply.toast(isSuccess ? 'success' : 'error', outcome.message);
      }
      return respond({request, reply, outcome});
    },
  );
}

export async function readOperation(operation, input) {
  const {status, message, details} = await operation.execute(input);
  if (status !== OutcomeStatus.SUCCESS) {
    throw Object.assign(new Error(message), {
      statusCode: StatusCodes.BAD_REQUEST,
    });
  }
  return details;
}

export function readFormCheckbox(formValue) {
  return formValue === 'true';
}

export function readFormList(formValue) {
  return formValue === undefined ? [] : [formValue].flat();
}

export function readFormChoices(shown, checked) {
  const checkedChoices = new Set(readFormList(checked));
  return partition(readFormList(shown), choice => checkedChoices.has(choice));
}
