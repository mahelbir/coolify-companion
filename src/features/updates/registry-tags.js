import {StatusCodes} from 'http-status-codes';
import {
  DOCKER_HUB_HOST,
  parseImageReference,
} from '../../lib/image-reference.js';
import {REGISTRY_TIMEOUT_MS} from './images.js';
import {findRegistryAuth, normalizeRegistryHost} from './registry-auth.js';

const TAG_PAGE_SIZE = 1000;
const TAG_PAGE_LIMIT = 20;
const DOCKER_HUB_API_HOST = 'registry-1.docker.io';
const DOCKER_HUB_OFFICIAL_NAMESPACE = 'library';
const AUTH_CHALLENGE_PATTERN =
  /([A-Za-z]+)\s+((?:[A-Za-z_]+="[^"]*"\s*,?\s*)+)/g;
const AUTH_PARAM_PATTERN = /([A-Za-z_]+)="([^"]*)"/g;
const LINK_NEXT_PATTERN = /<([^>]+)>\s*;\s*rel="?next"?/i;
const LOGIN_REQUIRED_MESSAGE = 'the registry asks for a login';

function toRegistryRepository(reference) {
  const {host, repository} = parseImageReference(reference);
  const isDockerHub = normalizeRegistryHost(host) === DOCKER_HUB_HOST;
  return {
    apiHost: isDockerHub ? DOCKER_HUB_API_HOST : host,
    name:
      isDockerHub && !repository.includes('/')
        ? `${DOCKER_HUB_OFFICIAL_NAMESPACE}/${repository}`
        : repository,
  };
}

export function toTagListUrl(reference) {
  const {apiHost, name} = toRegistryRepository(reference);
  const url = new URL(`https://${apiHost}/v2/${name}/tags/list`);
  url.searchParams.set('n', String(TAG_PAGE_SIZE));
  return url;
}

function readAuthChallenges(header) {
  return [...String(header ?? '').matchAll(AUTH_CHALLENGE_PATTERN)].map(
    ([, scheme, params]) => ({
      scheme: scheme.toLowerCase(),
      params: Object.fromEntries(
        [...params.matchAll(AUTH_PARAM_PATTERN)].map(([, name, value]) => [
          name.toLowerCase(),
          value,
        ]),
      ),
    }),
  );
}

function toBasicAuthorization({username, password}) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

async function requestToken(fetch, challenge, {credentials, name, signal}) {
  const tokenUrl = new URL(challenge.params.realm);
  if (challenge.params.service) {
    tokenUrl.searchParams.set('service', challenge.params.service);
  }
  tokenUrl.searchParams.set(
    'scope',
    challenge.params.scope ?? `repository:${name}:pull`,
  );
  const headers =
    credentials && tokenUrl.protocol === 'https:'
      ? {authorization: toBasicAuthorization(credentials)}
      : {};
  const response = await fetch(tokenUrl, {headers, signal});
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`the token request answered HTTP ${response.status}`);
  }
  const body = await response.json();
  const token = body.token ?? body.access_token;
  if (!token) {
    throw new Error('the registry gave no token');
  }
  return `Bearer ${token}`;
}

async function authorize(fetch, response, context) {
  const challenges = readAuthChallenges(
    response.headers.get('www-authenticate'),
  );
  const bearer = challenges.find(
    challenge => challenge.scheme === 'bearer' && challenge.params.realm,
  );
  if (bearer) {
    return requestToken(fetch, bearer, context);
  }
  const hasBasic = challenges.some(challenge => challenge.scheme === 'basic');
  if (hasBasic && context.credentials) {
    return toBasicAuthorization(context.credentials);
  }
  throw new Error(LOGIN_REQUIRED_MESSAGE);
}

function readNextPage(response, url) {
  const match = response.headers.get('link')?.match(LINK_NEXT_PATTERN);
  if (!match) {
    return null;
  }
  const next = new URL(match[1], url);
  return next.origin === url.origin ? next : null;
}

async function readTagPages(fetch, reference, {credentials, signal}) {
  const {name} = toRegistryRepository(reference);
  const tags = [];
  let authorization = null;
  let url = toTagListUrl(reference);
  for (let page = 0; url && page < TAG_PAGE_LIMIT; page += 1) {
    const headers = authorization ? {authorization} : {};
    let response = await fetch(url, {headers, signal});
    if (response.status === StatusCodes.UNAUTHORIZED && !authorization) {
      await response.body?.cancel();
      authorization = await authorize(fetch, response, {
        credentials,
        name,
        signal,
      });
      response = await fetch(url, {headers: {authorization}, signal});
    }
    if (response.status === StatusCodes.UNAUTHORIZED) {
      await response.body?.cancel();
      throw new Error(LOGIN_REQUIRED_MESSAGE);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    const body = await response.json();
    tags.push(...(body.tags ?? []));
    url = readNextPage(response, url);
  }
  if (url) {
    throw new Error(
      `the registry has more than ${TAG_PAGE_LIMIT} pages of tags`,
    );
  }
  return tags;
}

export async function listRegistryTags(
  {fetch = globalThis.fetch, readDockerConfig, timeoutMs = REGISTRY_TIMEOUT_MS},
  reference,
) {
  const credentials = findRegistryAuth(await readDockerConfig(), reference);
  try {
    return await readTagPages(fetch, reference, {
      credentials,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error.cause?.message ?? error.message;
    throw new Error(`Could not list tags: ${reason}`, {cause: error});
  }
}
