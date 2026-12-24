import {generateKeyPairSync} from 'node:crypto';
import {OAuthError, OAuthErrorCode} from '@modelcontextprotocol/server';
import {omit, pick, uniq} from 'es-toolkit';
import {StatusCodes} from 'http-status-codes';
import ms from 'ms';
import {errors, Provider} from 'oidc-provider';
import {describeRedirect, toClientName} from './client-description.js';
import {createClientIds} from './client-ids.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
} from './connections.js';
import {createTokenStorage, isClientCall} from './token-storage.js';

const EXPIRED_MESSAGE = 'This request has expired. Start again from your tool.';
const ACCOUNT_ID = 'admin';
const ACCESS_SCOPE = 'mcp';
const OIDC_SCOPES = `openid offline_access ${ACCESS_SCOPE}`;
const SIGNING_ALGORITHM = 'ES256';
const APPROVAL_TTL_SECONDS = ms('10m') / 1000;
const CODE_TTL_SECONDS = 60;
const CLIENT_DOCUMENT_CACHE_SECONDS = Object.freeze({
  min: APPROVAL_TTL_SECONDS,
  max: ms('1d') / 1000,
});
const CLIENT_DEFAULTS = Object.freeze({
  application_type: 'native',
  token_endpoint_auth_method: 'none',
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  id_token_signed_response_alg: SIGNING_ALGORITHM,
});
const REGISTERED_FIELDS = Object.freeze(['client_name', 'redirect_uris']);

export const MCP_PATH = '/mcp';
export const CONNECT_PATH = '/connect';
export const APPROVAL_PATH = `${CONNECT_PATH}/approve`;

async function withOpenRequest(work) {
  try {
    return await work();
  } catch (error) {
    throw error instanceof errors.SessionNotFound
      ? Object.assign(new Error(EXPIRED_MESSAGE, {cause: error}), {
          statusCode: StatusCodes.BAD_REQUEST,
        })
      : error;
  }
}

function withAccessScope(scope) {
  const askedScopes = [scope ?? []].flat().join(' ').split(' ');
  return uniq([...askedScopes.filter(Boolean), ACCESS_SCOPE]).join(' ');
}

function createSigningKey() {
  const {privateKey} = generateKeyPairSync('ec', {namedCurve: 'P-256'});
  return {
    ...privateKey.export({format: 'jwk'}),
    alg: SIGNING_ALGORITHM,
    use: 'sig',
  };
}

function createProvider({
  address,
  epoch,
  endpoint,
  storageKey,
  cookieNames,
  connections,
  renderError,
}) {
  const clientIds = createClientIds(storageKey);
  const provider = new Provider(address, {
    adapter: createTokenStorage({connections, epoch, clientIds}),
    jwks: {keys: [createSigningKey()]},
    cookies: {
      keys: [storageKey],
      names: {
        session: cookieNames.connectSession,
        interaction: cookieNames.connectInteraction,
        resume: cookieNames.connectResume,
      },
    },
    clientAuthMethods: ['none'],
    responseTypes: ['code'],
    scopes: OIDC_SCOPES.split(' '),
    clientDefaults: CLIENT_DEFAULTS,
    enabledJWA: {idTokenSigningAlgValues: [SIGNING_ALGORITHM]},
    routes: {
      authorization: CONNECT_PATH,
      token: `${MCP_PATH}/token`,
      registration: `${MCP_PATH}/register`,
      revocation: `${MCP_PATH}/revoke`,
      jwks: `${MCP_PATH}/jwks`,
    },
    ttl: {
      AccessToken: ACCESS_TOKEN_TTL_SECONDS,
      AuthorizationCode: CODE_TTL_SECONDS,
      Grant: APPROVAL_TTL_SECONDS,
      IdToken: APPROVAL_TTL_SECONDS,
      Interaction: APPROVAL_TTL_SECONDS,
      RefreshToken: REFRESH_TOKEN_TTL_SECONDS,
      Session: APPROVAL_TTL_SECONDS,
    },
    interactions: {url: (_, {uid}) => `${APPROVAL_PATH}/${uid}`},
    findAccount: (_, accountId) => ({
      accountId,
      claims: () => ({sub: accountId}),
    }),
    loadExistingGrant: ({oidc}) =>
      oidc.result?.consent?.grantId &&
      oidc.provider.Grant.find(oidc.result.consent.grantId),
    issueRefreshToken: () => true,
    rotateRefreshToken: true,
    expiresWithSession: () => false,
    renderError: async (context, _, error) => {
      context.type = 'html';
      context.body = await renderError(context.req, error);
    },
    features: {
      devInteractions: {enabled: false},
      dPoP: {enabled: false},
      userinfo: {enabled: false},
      rpInitiatedLogout: {enabled: false},
      pushedAuthorizationRequests: {enabled: false},
      revocation: {enabled: true},
      registration: {
        enabled: true,
        issueRegistrationAccessToken: false,
        idFactory: ({oidc}) => {
          const metadata = pick(oidc.body, REGISTERED_FIELDS);
          oidc.body = {...metadata, ...CLIENT_DEFAULTS};
          return clientIds.seal(metadata);
        },
      },
      clientIdMetadataDocument: {
        enabled: true,
        ack: 'draft-03',
        allowFetch: context => !isClientCall(context),
        cacheDuration: CLIENT_DOCUMENT_CACHE_SECONDS,
      },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => endpoint,
        useGrantedResource: () => true,
        getResourceServerInfo: (_, resource) => {
          if (resource !== endpoint) {
            throw new errors.InvalidTarget();
          }
          return {
            scope: ACCESS_SCOPE,
            audience: endpoint,
            accessTokenFormat: 'opaque',
            accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
          };
        },
      },
    },
  });
  provider.proxy = true;
  provider.use(async (context, next) => {
    if (context.path === CONNECT_PATH) {
      context.query = {
        ...omit(context.query, ['response_mode']),
        scope: withAccessScope(context.query.scope),
      };
    }
    await next();
    if (context.body?.response_modes_supported) {
      context.body.response_modes_supported = ['query'];
    }
  });
  return provider;
}

export function createAuthorization({
  address,
  epoch,
  storageKey,
  cookieNames,
  connections,
  renderError,
  log,
}) {
  const {host, protocol} = new URL(address);
  const endpoint = `${address}${MCP_PATH}`;
  const provider = createProvider({
    address,
    epoch,
    endpoint,
    storageKey,
    cookieNames,
    connections,
    renderError,
  });
  provider.on('server_error', (_, error) => {
    log.error({err: error}, 'MCP sign-in failed');
  });
  const respond = provider.callback();

  function setPublicAddress({headers}) {
    delete headers['x-forwarded-host'];
    headers.host = host;
    headers['x-forwarded-proto'] = protocol.slice(0, -1);
  }

  return Object.freeze({
    endpoint,
    accessScope: ACCESS_SCOPE,
    resourceMetadata: Object.freeze({
      resource: endpoint,
      authorization_servers: [address],
      scopes_supported: [ACCESS_SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Coolify Companion',
    }),

    respond(rawRequest, rawReply) {
      setPublicAddress(rawRequest);
      respond(rawRequest, rawReply);
    },

    readRequest(rawRequest, rawReply) {
      return withOpenRequest(async () => {
        const {params} = await provider.interactionDetails(
          rawRequest,
          rawReply,
        );
        const client = await provider.Client.find(params.client_id);
        return {
          clientName: toClientName(client.clientName),
          clientHost: client.clientIdMetadataDocument
            ? new URL(client.clientId).host
            : null,
          ...describeRedirect(params.redirect_uri),
        };
      });
    },

    approve(rawRequest, rawReply) {
      return withOpenRequest(async () => {
        const {params} = await provider.interactionDetails(
          rawRequest,
          rawReply,
        );
        const grant = new provider.Grant({
          accountId: ACCOUNT_ID,
          clientId: params.client_id,
        });
        grant.addOIDCScope(OIDC_SCOPES);
        grant.addResourceScope(endpoint, ACCESS_SCOPE);
        return provider.interactionResult(rawRequest, rawReply, {
          login: {accountId: ACCOUNT_ID, remember: false},
          consent: {grantId: await grant.save()},
        });
      });
    },

    deny(rawRequest, rawReply) {
      return withOpenRequest(() =>
        provider.interactionResult(rawRequest, rawReply, {
          error: 'access_denied',
          error_description: 'The administrator refused access.',
        }),
      );
    },

    async verifyAccessToken(token) {
      const accessToken = await provider.AccessToken.find(token);
      const connection =
        accessToken && (await connections.find(accessToken.grantId));
      if (!connection) {
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          'The access token is not valid.',
        );
      }
      return {
        token,
        clientId: accessToken.clientId,
        scopes: [...accessToken.scopes],
        expiresAt: accessToken.exp,
        resource: new URL(accessToken.aud),
      };
    },
  });
}
