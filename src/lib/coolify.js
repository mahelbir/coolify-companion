import {isIPv4, isIPv6} from 'node:net';
import {StatusCodes} from 'http-status-codes';
import isInsideContainer from 'is-inside-container';
import {execInContainer, inspectContainer, inspectNetwork} from './docker.js';
import {createExpiringCache} from './expiring-cache.js';
import {settings} from './settings.js';

const COOLIFY_CONTAINER = 'coolify';
const COOLIFY_DB_CONTAINER = 'coolify-db';
const COOLIFY_NETWORK = 'coolify';
const COOLIFY_PORT = 8080;
const REQUEST_TIMEOUT_MS = 30000;
const PUBLIC_ADDRESS_QUERY =
  'select fqdn, public_ipv4, public_ipv6 from instance_settings limit 1';
const COOLIFY_LOOKUP_TTL_MS = 60000;
const WEB_PROTOCOLS = new Set(['http:', 'https:']);
const RESOURCE_TABLE = /^standalone_[a-z_]+$/;
const NON_RESOURCE_TABLES = new Set(['standalone_dockers']);
const RESOURCE_TABLES_QUERY = `select c.table_name, bool_or(c.column_name = 'deleted_at')
from information_schema.columns c
where c.table_schema = current_schema()
  and (c.table_name in ('applications', 'services') or c.table_name like 'standalone\\_%')
group by c.table_name
having bool_or(c.column_name = 'uuid') and bool_or(c.column_name = 'environment_id')
order by c.table_name`;

export class CoolifyError extends Error {
  status;

  constructor(message, status = null) {
    super(message);
    this.name = 'CoolifyError';
    this.status = status;
  }
}

async function resolvePublishedUrl() {
  const port = await readPublishedPort();
  if (!port) {
    throw new CoolifyError(
      `No running "${COOLIFY_CONTAINER}" container publishes ${COOLIFY_PORT}/tcp.`,
    );
  }
  return `http://127.0.0.1:${port}`;
}

export async function resolveCoolifyUrl() {
  return isInsideContainer()
    ? `http://${COOLIFY_CONTAINER}:${COOLIFY_PORT}`
    : resolvePublishedUrl();
}

async function queryCoolifyDb(sql) {
  const {exitCode, stdout, stderr} = await execInContainer(
    COOLIFY_DB_CONTAINER,
    [
      'sh',
      '-c',
      'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -tA -F "|" -c "$1"',
      'sh',
      sql,
    ],
  );
  if (exitCode !== 0) {
    throw new CoolifyError(`Coolify database query failed: ${stderr.trim()}`);
  }
  return stdout
    .split('\n')
    .filter(Boolean)
    .map(line => line.split('|'));
}

function toFqdnUrl(fqdn) {
  const url = URL.parse(String(fqdn ?? '').trim());
  if (!url || !WEB_PROTOCOLS.has(url.protocol)) {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function toAddressUrl({ipv4, ipv6, port}) {
  const portNumber = Number(port);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    return null;
  }
  const v4 = String(ipv4 ?? '').trim();
  const v6 = String(ipv6 ?? '').trim();
  if (isIPv4(v4)) {
    return `http://${v4}:${portNumber}`;
  }
  return isIPv6(v6) ? `http://[${v6}]:${portNumber}` : null;
}

export function toCoolifyPublicUrl({fqdn, ipv4, ipv6, port}) {
  return toFqdnUrl(fqdn) ?? toAddressUrl({ipv4, ipv6, port});
}

async function readPublishedPort() {
  const coolify = await inspectContainer(COOLIFY_CONTAINER);
  return (
    coolify?.NetworkSettings?.Ports?.[`${COOLIFY_PORT}/tcp`]?.find(
      binding => binding?.HostPort,
    )?.HostPort ?? null
  );
}

async function readPublicUrl() {
  const [[[fqdn, ipv4, ipv6] = []], port] = await Promise.all([
    queryCoolifyDb(PUBLIC_ADDRESS_QUERY),
    readPublishedPort().catch(() => null),
  ]);
  return toCoolifyPublicUrl({fqdn, ipv4, ipv6, port});
}

export const getCoolifyPublicUrl = createExpiringCache(readPublicUrl, {
  ttlMs: COOLIFY_LOOKUP_TTL_MS,
  fallback: null,
});

function toRouteSegment(table) {
  if (table === 'applications') {
    return 'application';
  }
  if (table === 'services') {
    return 'service';
  }
  return RESOURCE_TABLE.test(table) && !NON_RESOURCE_TABLES.has(table)
    ? 'database'
    : null;
}

async function readResourcePaths() {
  const tables = await queryCoolifyDb(RESOURCE_TABLES_QUERY);
  const selects = tables
    .map(([table, hasDeletedAt]) => ({
      table,
      segment: toRouteSegment(table),
      hasDeletedAt: hasDeletedAt === 't',
    }))
    .filter(({segment}) => segment !== null)
    .map(
      ({table, segment, hasDeletedAt}) =>
        `select r.uuid, '/project/' || p.uuid || '/environment/' || e.uuid || '/${segment}/' || r.uuid from ${table} r join environments e on e.id = r.environment_id join projects p on p.id = e.project_id${hasDeletedAt ? ' where r.deleted_at is null' : ''}`,
    );
  if (selects.length === 0) {
    return new Map();
  }
  return new Map(await queryCoolifyDb(selects.join(' union all ')));
}

const getResourcePaths = createExpiringCache(readResourcePaths, {
  ttlMs: COOLIFY_LOOKUP_TTL_MS,
  fallback: new Map(),
});

export async function getResourceUuids() {
  return new Set((await getResourcePaths()).keys());
}

export async function getResourceLinks() {
  const [baseUrl, paths] = await Promise.all([
    getCoolifyPublicUrl(),
    getResourcePaths(),
  ]);
  if (!baseUrl) {
    return new Map();
  }
  return new Map(
    [...paths].map(([uuid, linkPath]) => [uuid, `${baseUrl}${linkPath}`]),
  );
}

async function resolveToken(token) {
  const value = token ?? (await settings.get('coolify.apiToken'));
  if (!value) {
    throw new CoolifyError('The Coolify API token is not set.');
  }
  return value;
}

export async function postToCoolify(
  path,
  body,
  {token, accept = 'application/json', timeoutMs = REQUEST_TIMEOUT_MS} = {},
) {
  const [baseUrl, bearer] = await Promise.all([
    resolveCoolifyUrl(),
    resolveToken(token),
  ]);
  const response = await fetch(new URL(path, baseUrl), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      Accept: accept,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return {status: response.status, text: await response.text()};
}

function callDeploy(body, token) {
  return postToCoolify('/api/v1/deploy', body, {token});
}

export async function verifyToken(token) {
  const {status, text} = await callDeploy({}, token);
  return {isValid: status === StatusCodes.BAD_REQUEST, status, text};
}

export function describeTokenCheck({isValid, status}) {
  if (isValid) {
    return null;
  }
  if (status === StatusCodes.UNAUTHORIZED) {
    return 'Coolify rejected the API token.';
  }
  if (status === StatusCodes.FORBIDDEN) {
    return 'Coolify refused the API request. Enable API access and add the range shown in Settings to Allowed IPs in Coolify.';
  }
  return `Coolify answered the token check with HTTP ${status}.`;
}

export function toNetworkRanges(network) {
  return (network?.IPAM?.Config ?? [])
    .map(entry => entry.Subnet)
    .filter(Boolean);
}

export async function readApiSourceRanges() {
  return toNetworkRanges(await inspectNetwork(COOLIFY_NETWORK));
}

export async function deploy(uuid) {
  const {status, text} = await callDeploy({uuid, force: false});
  if (status !== StatusCodes.OK) {
    throw new CoolifyError(`Deploy failed (HTTP ${status}): ${text}`, status);
  }
  return parseDeployBody(text);
}

export function parseDeployBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
