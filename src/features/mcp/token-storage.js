import {omit} from 'es-toolkit';
import {errors, Provider} from 'oidc-provider';
import {createMemoryAdapter} from 'oidc-provider/lib/adapters/memory_adapter.js';

const CLIENT_CALL_ROUTES = new Set(['token', 'revocation']);

export function isClientCall(context = Provider.ctx) {
  return CLIENT_CALL_ROUTES.has(context?.oidc.route);
}

export function createTokenStorage({connections, epoch, clientIds}) {
  const createMemoryStorage = createMemoryAdapter();
  const memoryGrants = createMemoryStorage('Grant');
  const memoryAccessTokens = createMemoryStorage('AccessToken');

  async function trackUse(grantId) {
    const {client, entities} = Provider.ctx.oidc;
    if (entities.AuthorizationCode === undefined) {
      await connections.markUsed(grantId);
      return;
    }
    const isOpened = await connections.open(grantId, {
      epoch,
      client: client.metadata(),
      redirectUri: entities.AuthorizationCode.redirectUri,
      grant: omit(await memoryGrants.find(grantId), ['exp']),
    });
    if (!isOpened) {
      throw new errors.InvalidGrant('MCP was turned off or moved');
    }
  }

  const storages = {
    Client: {
      async upsert() {},
      async find(clientId) {
        return (
          clientIds.open(clientId) ??
          (isClientCall() ? connections.findClient(clientId) : undefined)
        );
      },
    },

    Grant: {
      upsert: (grantId, payload, expiresIn) =>
        memoryGrants.upsert(grantId, payload, expiresIn),
      async find(grantId) {
        const connection = await connections.find(grantId);
        return connection?.grant ?? memoryGrants.find(grantId);
      },
      async destroy(grantId) {
        await memoryGrants.destroy(grantId);
        await connections.remove(grantId);
      },
    },

    AccessToken: {
      async upsert(token, payload, expiresIn) {
        await trackUse(payload.grantId);
        await memoryAccessTokens.upsert(token, payload, expiresIn);
      },
      find: token => memoryAccessTokens.find(token),
      destroy: token => memoryAccessTokens.destroy(token),
      revokeByGrantId: grantId => memoryAccessTokens.revokeByGrantId(grantId),
    },

    RefreshToken: {
      upsert: (token, payload, expiresIn) =>
        connections.addRefreshToken(payload.grantId, token, {
          payload,
          expiresIn,
        }),
      find: token => connections.findRefreshToken(token),
      consume: token => connections.consumeRefreshToken(token),
      async destroy() {},
      revokeByGrantId: grantId => connections.remove(grantId),
    },
  };

  return model => storages[model] ?? createMemoryStorage(model);
}
