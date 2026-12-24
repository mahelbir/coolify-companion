import {createHash} from 'node:crypto';
import {Mutex, omit, omitBy} from 'es-toolkit';
import ms from 'ms';
import {runLimited} from '../../lib/run-limited.js';
import {putState, state} from '../../lib/settings.js';

export const ACCESS_TOKEN_TTL_SECONDS = ms('1h') / 1000;
export const REFRESH_TOKEN_TTL_SECONDS = ms('90d') / 1000;
export const REFRESH_REUSE_GRACE_SECONDS = 60;
const CONSUMED_TOKEN_KEEP_SECONDS = ms('1d') / 1000;

function toEpochSeconds(time = Date.now()) {
  return Math.floor(time / 1000);
}

function toTokenHash(token) {
  return createHash('sha256').update(token).digest('base64url');
}

function isTokenKept({expiresAt, consumedAt}, now) {
  return (
    expiresAt > now &&
    (consumedAt === null || consumedAt + CONSUMED_TOKEN_KEEP_SECONDS > now)
  );
}

function isConnectionLive({refreshTokens, usedAt}, now) {
  return (
    toEpochSeconds(Date.parse(usedAt)) + ACCESS_TOKEN_TTL_SECONDS > now ||
    refreshTokens.some(
      ({expiresAt, consumedAt}) => expiresAt > now && consumedAt === null,
    )
  );
}

export function createConnections() {
  const mutex = new Mutex();
  let epoch = 0;

  async function readConnections() {
    const now = toEpochSeconds();
    return omitBy(
      await state.get('mcp.connections'),
      connection => !isConnectionLive(connection, now),
    );
  }

  function saveConnections(change) {
    return runLimited(mutex, async () =>
      putState({'mcp.connections': change(await readConnections())}),
    );
  }

  function updateConnection(id, change) {
    return saveConnections(connections =>
      Object.hasOwn(connections, id)
        ? {
            ...connections,
            [id]: {...connections[id], ...change(connections[id])},
          }
        : connections,
    );
  }

  async function locateRefreshToken(token) {
    const hash = toTokenHash(token);
    const connections = Object.entries(await readConnections());
    for (const [id, {refreshTokens}] of connections) {
      const refreshToken = refreshTokens.find(saved => saved.hash === hash);
      if (refreshToken) {
        return {id, refreshToken};
      }
    }
    return null;
  }

  return Object.freeze({
    async list() {
      return Object.entries(await readConnections()).map(
        ([id, connection]) => ({id, ...connection}),
      );
    },

    async find(id) {
      const connections = await readConnections();
      return Object.hasOwn(connections, id) ? connections[id] : undefined;
    },

    async findClient(clientId) {
      return Object.values(await readConnections()).find(
        ({client}) => client.client_id === clientId,
      )?.client;
    },

    getEpoch() {
      return epoch;
    },

    async open(id, {epoch: openedEpoch, client, redirectUri, grant}) {
      const connectedAt = new Date().toISOString();
      let isOpened = false;
      await saveConnections(connections => {
        isOpened = openedEpoch === epoch;
        return isOpened
          ? {
              ...connections,
              [id]: {
                client,
                redirectUri,
                grant,
                connectedAt,
                usedAt: connectedAt,
                refreshTokens: [],
              },
            }
          : connections;
      });
      return isOpened;
    },

    markUsed(id) {
      return updateConnection(id, () => ({usedAt: new Date().toISOString()}));
    },

    addRefreshToken(id, token, {payload, expiresIn}) {
      const now = toEpochSeconds();
      return updateConnection(id, ({refreshTokens}) => ({
        refreshTokens: [
          ...refreshTokens.filter(refreshToken =>
            isTokenKept(refreshToken, now),
          ),
          {
            hash: toTokenHash(token),
            payload: omit(payload, ['jti']),
            expiresAt: now + expiresIn,
            consumedAt: null,
          },
        ],
      }));
    },

    async findRefreshToken(token) {
      const located = await locateRefreshToken(token);
      if (located === null) {
        return undefined;
      }
      const {payload, consumedAt} = located.refreshToken;
      const isReused =
        consumedAt !== null &&
        consumedAt + REFRESH_REUSE_GRACE_SECONDS <= toEpochSeconds();
      return {
        ...payload,
        jti: token,
        ...(isReused && {consumed: consumedAt}),
      };
    },

    async consumeRefreshToken(token) {
      const located = await locateRefreshToken(token);
      if (located === null) {
        return;
      }
      const {hash} = located.refreshToken;
      await updateConnection(located.id, ({refreshTokens}) => ({
        usedAt: new Date().toISOString(),
        refreshTokens: refreshTokens.map(refreshToken =>
          refreshToken.hash === hash
            ? {
                ...refreshToken,
                consumedAt: refreshToken.consumedAt ?? toEpochSeconds(),
              }
            : refreshToken,
        ),
      }));
    },

    remove(id) {
      return saveConnections(connections => omit(connections, [id]));
    },

    clear() {
      epoch += 1;
      return saveConnections(() => ({}));
    },
  });
}

export const connections = createConnections();
