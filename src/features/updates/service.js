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
import {createUpdateChecker, withConfiguredImages} from './checker.js';
import {
  createImagePuller,
  listImageOrigins,
  PULL_LIMIT,
  readRegistryDigest,
  resolveImageOrigins,
  toImageOrigin,
} from './images.js';
import {readDockerConfig} from './registry-auth.js';
import {listRegistryTags} from './registry-tags.js';
import {buildUpdateRows} from './rows.js';
import {getResourceSettings} from './settings-schema.js';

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

export async function readUpdateSettings(key) {
  return getResourceSettings(await readResources(), key);
}

export function patchUpdateResources(resources) {
  return patchSettings({updates: {resources}});
}

export const updateChecker = createUpdateChecker({
  listContainers: listUpdateContainers,
  listAllContainers: () => listCoolifyContainers({isAll: true}),
  readImageOrigins: containers => readImageOrigins(containers),
  readImageDigests: async imageId =>
    (await inspectImage(imageId)).RepoDigests ?? [],
  readConfiguredImage,
  readRegistryDigest: reference =>
    readRegistryDigest({docker, readDockerConfig}, reference),
  listRegistryTags: reference =>
    listRegistryTags({readDockerConfig}, reference),
  pullImage: reference => puller.pull(reference),
  deploy,
  verifyToken: () => verifyToken(),
  readResources,
  writeResourceSettings: (key, patch) => patchUpdateResources({[key]: patch}),
  readRecords,
  writeRecord: (key, record) =>
    patchState({updates: {resources: {[key]: record}}}),
  writeTokenError: tokenError => patchState({updates: {tokenError}}),
  onError: error => logger.error({err: error}, 'Update check failed'),
});

function inspectImage(reference) {
  return docker.getImage(reference).inspect();
}

async function inspectImageOrigins(imageIds) {
  const images = await Promise.all(
    uniq(imageIds).map(id => inspectImage(id).catch(() => null)),
  );
  return new Map(
    images.filter(Boolean).map(image => [image.Id, toImageOrigin(image)]),
  );
}

async function readImageOrigins(containers, {isFullList = true} = {}) {
  const imageOrigins = isFullList
    ? await listImageOrigins(docker)
    : await inspectImageOrigins(containers.map(container => container.imageId));
  return resolveImageOrigins({imageOrigins, containers, inspectImage});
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
  let imageOrigins = new Map();
  if (containers.length > 0) {
    imageOrigins = await readImageOrigins(containers, {
      isFullList: key === null,
    }).catch(() => new Map());
  }
  const rows = buildUpdateRows({
    containers,
    imageOrigins,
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
