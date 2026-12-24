import {createMcpHandler, McpServer} from '@modelcontextprotocol/server';
import {OutcomeStatus} from './operations.js';
import {toPublicError} from './public-error.js';

function toToolSchema(schema) {
  const {jsonSchema, vendor, version} = schema['~standard'];
  return {
    '~standard': {
      jsonSchema,
      vendor,
      version,
      validate: value => ({value}),
    },
  };
}

function toToolResult(outcome) {
  return {
    content: [{type: 'text', text: JSON.stringify(outcome)}],
    isError: outcome.status !== OutcomeStatus.SUCCESS,
  };
}

export function createToolHandler(
  operations,
  {name, version, instructions, log},
) {
  async function runOperation(operation, input) {
    try {
      return toToolResult(await operation.execute(input));
    } catch (error) {
      const {isInternal, message} = toPublicError(error);
      if (isInternal) {
        log.error({err: error}, `MCP tool "${operation.name}" failed`);
      }
      return {content: [{type: 'text', text: message}], isError: true};
    }
  }

  return createMcpHandler(
    () => {
      const server = new McpServer({name, version}, {instructions});
      for (const operation of operations) {
        server.registerTool(
          operation.name,
          {
            description: operation.description,
            inputSchema: toToolSchema(operation.input),
            annotations: {readOnlyHint: operation.isReadOnly},
          },
          input => runOperation(operation, input),
        );
      }
      return server;
    },
    {
      onerror: error => log.warn({err: error}, 'MCP request refused'),
      logger: {
        debug: message => log.debug(message),
        warn: message => log.warn(message),
      },
    },
  );
}
