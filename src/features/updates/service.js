import {uniq} from 'es-toolkit';
import {deploy, getResourceLinks, verifyToken} from '../../lib/coolify.js';
import {
  docker,
  inspectContainer,
  listCoolifyContainers,
} from '../../lib/docker.js';
import {createLogger} from '../../lib/logger.js';
import {
  patchSettings,
  patchState,
  settings,
  state,
} from '../../lib/settings.js';
import {
  createUpdateChecker,
  PULL_LIMIT,
  withConfiguredImages,
} from './checker.js';
import {
  createImagePuller,
  isBuiltLocally,
  listRegistryImageIds,
} from './images.js';
import {readDockerConfig} from './registry-auth.js';
import {buildUpdateRows} from './rows.js';

const logger = createLogger('updates');

const puller = createImagePuller({
  docker,
  limit: PULL_LIMIT,
  readDockerConfig,
});

async function readConfiguredImage(id) {
  return (await inspectContainer(id))?.Config?.Image;
}

async function listUpdateContainers() {
  return withConfiguredImages(await listCoolifyContainers(), id =>
    readConfiguredImage(id).catch(() => null),
  );
}

async function readResources() {
  return (await settings.get('updates.resources')) ?? {};
}

async function readRecords() {
  return (await state.get('updates.resources')) ?? {};
}

export const updateChecker = createUpdateChecker({
  listContainers: listUpdateContainers,
  listAllContainers: () => listCoolifyContainers({isAll: true}),
  readRegistryImageIds: () => listRegistryImageIds(docker),
  readConfiguredImage,
  pullImage: reference => puller.pull(reference),
  deploy,
  verifyToken: () => verifyToken(),
  readResources,
  writeResourceSettings: (key, patch) =>
    patchSettings({updates: {resources: {[key]: patch}}}),
  readRecords,
  writeRecord: (key, record) =>
    patchState({updates: {resources: {[key]: record}}}),
  writeTokenError: tokenError => patchState({updates: {tokenError}}),
  onError: error => logger.error({err: error}, 'Update check failed'),
});

async function inspectRegistryImageIds(imageIds) {
  const registryIds = await Promise.all(
    uniq(imageIds).map(async id => {
      try {
        const image = await docker.getImage(id).inspect();
        return isBuiltLocally(image) ? [] : [id];
      } catch {
        return [];
      }
    }),
  );
  return new Set(registryIds.flat());
}

async function readContainers() {
  try {
    return {containers: await listUpdateContainers(), dockerError: null};
  } catch (error) {
    return {
      containers: [],
      dockerError: `Docker is not reachable: ${error.message}`,
    };
  }
}

export async function loadUpdateRows({key = null} = {}) {
  const [{containers: all, dockerError}, resources, records, links] =
    await Promise.all([
      readContainers(),
      readResources(),
      readRecords(),
      getResourceLinks().catch(() => new Map()),
    ]);
  const containers =
    key === null ? all : all.filter(container => container.project === key);
  let registryImageIds = new Set();
  if (containers.length > 0) {
    registryImageIds =
      key === null
        ? await listRegistryImageIds(docker).catch(() => new Set())
        : await inspectRegistryImageIds(containers.map(item => item.imageId));
  }
  const rows = buildUpdateRows({
    containers,
    registryImageIds,
    resources,
    records,
    links,
    isChecking: rowKey => updateChecker.isChecking(rowKey),
  });
  return {rows, dockerError};
}

export async function loadTokenStatus() {
  const [apiToken, tokenError] = await Promise.all([
    settings.get('coolify.apiToken'),
    state.get('updates.tokenError'),
  ]);
  return {hasToken: Boolean(apiToken), tokenError: tokenError ?? null};
}
