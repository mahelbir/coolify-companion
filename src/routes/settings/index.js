import {mcpOperations} from '../../features/mcp/operations.js';
import {settingsOperations} from '../../features/settings/operations.js';
import {
  postOperation,
  readFormCheckbox,
  readOperation,
  sendEmpty,
} from '../../lib/operation-routes.js';
import {OutcomeStatus} from '../../lib/operations.js';

const PAGE = 'pages/settings/index.njk';
const TOKEN_FORM = 'pages/settings/token-form.njk';
const MCP_BLOCK = 'pages/settings/mcp.njk';
const MCP_CONNECTIONS = 'pages/settings/mcp-connections.njk';

function renderMcp(context) {
  const {reply, outcome} = context;
  return outcome.status === OutcomeStatus.INVALID
    ? sendEmpty(context)
    : reply.page(MCP_BLOCK, {mcp: outcome.details});
}

export default async function settingsRoutes(fastify) {
  fastify.get('/', async (request, reply) => {
    const [settings, mcp] = await Promise.all([
      readOperation(settingsOperations.get),
      readOperation(mcpOperations.get),
    ]);
    return reply.page(PAGE, {title: 'Settings', ...settings, mcp});
  });

  postOperation(fastify, '/token', settingsOperations.tokenSave, {
    respond: context =>
      context.outcome.status === OutcomeStatus.INVALID
        ? sendEmpty(context)
        : context.reply.page(TOKEN_FORM, context.outcome.details),
  });

  postOperation(fastify, '/token/test', settingsOperations.tokenTest);

  fastify.get('/mcp/connections', async (request, reply) =>
    reply.page(MCP_CONNECTIONS, {mcp: await readOperation(mcpOperations.get)}),
  );

  postOperation(fastify, '/mcp/enable', mcpOperations.enable, {
    respond: renderMcp,
  });

  postOperation(fastify, '/mcp/disable', mcpOperations.disable, {
    respond: renderMcp,
  });

  postOperation(fastify, '/mcp/coolify', mcpOperations.coolifySave, {
    toInput: ({isIncluded}) => ({isIncluded: readFormCheckbox(isIncluded)}),
  });

  postOperation(
    fastify,
    '/mcp/connections/delete',
    mcpOperations.connectionDelete,
    {respond: renderMcp},
  );
}
