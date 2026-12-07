import {StatusCodes} from 'http-status-codes';
import {config} from '../../config/index.js';
import {UFW_MANAGER_URL} from '../../features/firewall/detection.js';
import {
  ADDRESS_LOOKUP_URL,
  bulkDeleteInputSchema,
  deleteInputSchema,
  ruleInputSchema,
} from '../../features/firewall/rule-input.js';
import {firewallService} from '../../features/firewall/service.js';

const PAGE = 'pages/firewall/index.njk';
const RULES_BLOCK = 'pages/firewall/rules.njk';
const RULES_BLOCK_ID = 'firewall-rules';
const INVALID_INPUT_MESSAGE = 'Check the form and try again.';

function toValidationMessage(error) {
  return error.validation?.[0]?.message ?? INVALID_INPUT_MESSAGE;
}

export default async function firewallRoutes(fastify, opts) {
  const service = opts.firewallService ?? firewallService;

  async function renderRules(reply) {
    return reply.page(RULES_BLOCK, await service.getRulesBlock());
  }

  function refuse(reply, message) {
    return reply
      .toast('error', message)
      .code(StatusCodes.UNPROCESSABLE_ENTITY)
      .send();
  }

  async function respond(reply, outcome) {
    reply.toast(outcome.type, outcome.message);
    if (!outcome.shouldRefresh) {
      return reply.code(StatusCodes.UNPROCESSABLE_ENTITY).send();
    }
    return renderRules(reply);
  }

  fastify.get('/', async (request, reply) => {
    if (request.htmxTarget === RULES_BLOCK_ID) {
      return renderRules(reply);
    }
    return reply.page(PAGE, {
      title: 'Firewall',
      ufwManagerUrl: UFW_MANAGER_URL,
      ufwManagerImage: config.ufwManagerImage,
      addressLookupUrl: ADDRESS_LOOKUP_URL,
      ...(await service.getPage()),
    });
  });

  fastify.post(
    '/rules',
    {schema: {body: ruleInputSchema}, attachValidation: true},
    async (request, reply) => {
      if (request.validationError) {
        return refuse(reply, toValidationMessage(request.validationError));
      }
      return respond(reply, await service.addRule(request.body));
    },
  );

  fastify.post(
    '/rules/delete',
    {schema: {body: deleteInputSchema}, attachValidation: true},
    async (request, reply) => {
      if (request.validationError) {
        return refuse(reply, toValidationMessage(request.validationError));
      }
      return respond(reply, await service.deleteRule(request.body));
    },
  );

  fastify.post(
    '/rules/delete-selected',
    {schema: {body: bulkDeleteInputSchema}, attachValidation: true},
    async (request, reply) => {
      if (request.validationError) {
        return refuse(reply, toValidationMessage(request.validationError));
      }
      return respond(reply, await service.deleteRules(request.body.rules));
    },
  );
}
