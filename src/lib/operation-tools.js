import {
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
} from '@modelcontextprotocol/server';
import {z} from 'zod';
import {OutcomeStatus} from './operations.js';
import {toPublicError} from './public-error.js';

export const TOOL_CALL_METHOD = 'tools/call';
const INTRODUCING_METHODS = new Set(['initialize', 'server/discover']);

function toTool({name, description, input, isReadOnly}) {
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(input, {io: 'input'}),
    annotations: {readOnlyHint: isReadOnly},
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
  {name, version, instructions, log, openUpstream = async () => null},
) {
  const tools = operations.map(toTool);
  const operationsByName = new Map(
    operations.map(operation => [operation.name, operation]),
  );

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

  async function askUpstream(upstream, request) {
    try {
      return await upstream.request(request);
    } catch (error) {
      log.warn({err: error}, `MCP request "${request.method}" failed upstream`);
      throw error;
    }
  }

  async function readIntroduction(upstream) {
    try {
      return await askUpstream(upstream, upstream.introduction);
    } catch {
      return {};
    }
  }

  async function listTools(request, upstream) {
    const ownTools = request.params?.cursor === undefined ? tools : [];
    if (upstream === null) {
      return {tools: ownTools};
    }
    try {
      const upstreamPage = await askUpstream(upstream, request);
      return {
        ...upstreamPage,
        tools: [
          ...ownTools,
          ...upstreamPage.tools.filter(
            tool => !operationsByName.has(tool.name),
          ),
        ],
      };
    } catch {
      return {tools: ownTools};
    }
  }

  async function answerRequest(request, upstream) {
    const isToolCall = request.method === TOOL_CALL_METHOD;
    const toolName = request.params?.name;
    const operation = isToolCall && operationsByName.get(toolName);
    if (operation) {
      return runOperation(operation, request.params.arguments ?? {});
    }
    if (upstream !== null) {
      return askUpstream(upstream, request);
    }
    throw isToolCall
      ? new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Tool ${toolName} not found`,
        )
      : new ProtocolError(ProtocolErrorCode.MethodNotFound, 'Method not found');
  }

  function createHandler({isIntroducing}) {
    return createMcpHandler(
      async () => {
        const upstream = await openUpstream();
        const introduction =
          isIntroducing && upstream !== null
            ? await readIntroduction(upstream)
            : {};
        const server = new Server(
          {name, version},
          {
            instructions: [instructions, introduction.instructions]
              .filter(Boolean)
              .join('\n\n'),
            capabilities: {...introduction.capabilities, tools: {}},
          },
        );
        server.setRequestHandler('tools/list', request =>
          listTools(request, upstream),
        );
        server.fallbackRequestHandler = request =>
          answerRequest(request, upstream);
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

  const introducingHandler = createHandler({isIntroducing: true});
  const workingHandler = createHandler({isIntroducing: false});

  return Object.freeze({
    fetch(request, options) {
      const messages = [options?.parsedBody].flat();
      const isIntroducing = messages.some(message =>
        INTRODUCING_METHODS.has(message?.method),
      );
      const handler = isIntroducing ? introducingHandler : workingHandler;
      return handler.fetch(request, options);
    },
    close: () =>
      Promise.all([introducingHandler.close(), workingHandler.close()]),
  });
}
