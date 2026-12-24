import {StatusCodes} from 'http-status-codes';
import {firewallOperations} from '../../features/firewall/operations.js';
import {
  postOperation,
  readFormList,
  readOperation,
} from '../../lib/operation-routes.js';

const PAGE = 'pages/firewall/index.njk';
const RULES_BLOCK = 'pages/firewall/rules.njk';
const RULES_BLOCK_ID = 'firewall-rules';
const SELECTED_RULE_PATTERN = /^(\d+):([\s\S]+)$/;

function toRule({number, signature}) {
  return {number: Number(number), signature};
}

function toSelectedRule(formValue) {
  const [, number, signature] = SELECTED_RULE_PATTERN.exec(formValue) ?? [];
  return toRule({number, signature});
}

export default async function firewallRoutes(fastify, opts) {
  const operations = opts.firewallOperations ?? firewallOperations;

  async function renderRules(reply) {
    return reply.page(RULES_BLOCK, await readOperation(operations.rulesList));
  }

  function respond({reply, outcome}) {
    return outcome.details.shouldRefresh
      ? renderRules(reply)
      : reply.code(StatusCodes.UNPROCESSABLE_ENTITY).send();
  }

  fastify.get('/', async (request, reply) => {
    if (request.htmxTarget === RULES_BLOCK_ID) {
      return renderRules(reply);
    }
    return reply.page(PAGE, {
      title: 'Firewall',
      ...(await readOperation(operations.get)),
    });
  });

  postOperation(fastify, '/rules', operations.ruleAdd, {respond});

  postOperation(fastify, '/rules/delete', operations.rulesDelete, {
    toInput: form => ({rules: [toRule(form)]}),
    respond,
  });

  postOperation(fastify, '/rules/delete-selected', operations.rulesDelete, {
    toInput: form => ({rules: readFormList(form.rules).map(toSelectedRule)}),
    respond,
  });
}
