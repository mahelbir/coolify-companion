import {createServer} from 'node:http';

const PORT = 8080;
const DEPLOY_PATH = '/api/v1/deploy';
const DEPLOYMENTS_PATH = '/e2e/deployments';
const MCP_PATH = '/mcp';
const MCP_TOOL_NAME = 'coolify_e2e_tool';
const deployments = [];

function send(response, status, payload) {
  response.writeHead(status, {'content-type': 'application/json'});
  response.end(JSON.stringify(payload));
}

function readUuid(url, body) {
  const fromQuery = url.searchParams.get('uuid');
  if (fromQuery) {
    return fromQuery;
  }
  return body ? (JSON.parse(body).uuid ?? null) : null;
}

function answerMcp({id, method, params}) {
  const results = {
    initialize: {
      protocolVersion: '2025-06-18',
      capabilities: {tools: {}},
      serverInfo: {name: 'Coolify', version: '1'},
    },
    'tools/list': {
      tools: [{name: MCP_TOOL_NAME, inputSchema: {type: 'object'}}],
    },
    'tools/call': {
      content: [{type: 'text', text: `Coolify ran ${params?.name}.`}],
    },
  };
  return {jsonrpc: '2.0', id, result: results[method]};
}

function handle(request, response, body) {
  const url = new URL(request.url, 'http://coolify');
  if (request.method === 'GET' && url.pathname === DEPLOYMENTS_PATH) {
    return send(response, 200, deployments);
  }
  if (
    request.method !== 'POST' ||
    ![DEPLOY_PATH, MCP_PATH].includes(url.pathname)
  ) {
    return send(response, 404, {message: 'Not found.'});
  }
  if (request.headers.authorization !== `Bearer ${process.env.E2E_API_TOKEN}`) {
    return send(response, 401, {message: 'Unauthenticated.'});
  }
  if (url.pathname === MCP_PATH) {
    return send(response, 200, answerMcp(JSON.parse(body)));
  }
  let uuid;
  try {
    uuid = readUuid(url, body);
  } catch {
    return send(response, 400, {message: 'Invalid JSON.'});
  }
  if (!uuid) {
    return send(response, 400, {message: 'You must provide uuid or tag.'});
  }
  deployments.push(uuid);
  return send(response, 200, {
    deployments: [
      {
        message: 'Application deployment queued.',
        resource_uuid: uuid,
        deployment_uuid: `deployment-${deployments.length}`,
      },
    ],
  });
}

createServer((request, response) => {
  let body = '';
  request.on('data', chunk => {
    body += chunk;
  });
  request.on('end', () => handle(request, response, body));
}).listen(PORT);
