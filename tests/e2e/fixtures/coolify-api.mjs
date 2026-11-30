import {createServer} from 'node:http';

const PORT = 8080;
const DEPLOY_PATH = '/api/v1/deploy';
const DEPLOYMENTS_PATH = '/e2e/deployments';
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

function handle(request, response, body) {
  const url = new URL(request.url, 'http://coolify');
  if (request.method === 'GET' && url.pathname === DEPLOYMENTS_PATH) {
    return send(response, 200, deployments);
  }
  if (request.method !== 'POST' || url.pathname !== DEPLOY_PATH) {
    return send(response, 404, {message: 'Not found.'});
  }
  if (request.headers.authorization !== `Bearer ${process.env.E2E_API_TOKEN}`) {
    return send(response, 401, {message: 'Unauthenticated.'});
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
