import {groupBy, Semaphore, uniq} from 'es-toolkit';
import {describeTokenCheck} from '../../lib/coolify.js';
import {isBuiltByCoolify, isBuiltLocally} from './images.js';
import {isDue} from './schedule.js';
import {CheckResult} from './state-schema.js';

export const PULL_LIMIT = 2;
export const DEPLOY_LIMIT = 3;
const NEWER_IMAGE_MESSAGE = 'Newer image found.';
const DEPLOY_QUEUED_MESSAGE = 'Deploy queued.';
const NOT_RUNNING_MESSAGE = 'The container is not running.';
const BUILT_LOCALLY_MESSAGE =
  'The image is built locally and cannot be pulled.';
const PULL_REQUEST_ID_LABEL = 'coolify.pullRequestId';

export function isPreviewContainer(container) {
  return Number(container.labels?.[PULL_REQUEST_ID_LABEL] || 0) !== 0;
}

export function collectServices(containers) {
  const groups = groupBy(
    containers.filter(container => !isPreviewContainer(container)),
    container => container.key,
  );
  return Object.values(groups).map(group => ({
    ...group[0],
    imageIds: uniq(group.map(container => container.imageId)),
  }));
}

export function isLockedContainer(container, repoDigests) {
  return (
    isBuiltLocally(repoDigests.get(container.imageId)) ||
    isBuiltByCoolify(container.image, container.project)
  );
}

export function selectDueServices({
  containers,
  repoDigests,
  services,
  records,
  now,
  checkingKeys = new Set(),
}) {
  return collectServices(containers).filter(
    container =>
      services[container.key]?.isEnabled === true &&
      !checkingKeys.has(container.key) &&
      !isLockedContainer(container, repoDigests) &&
      isDue({
        record: records[container.key],
        interval: services[container.key].interval,
        now,
      }),
  );
}

export function groupByImage(candidates) {
  return groupBy(candidates, candidate => candidate.reference);
}

export function groupByResource(candidates) {
  return groupBy(candidates, candidate => candidate.project);
}

function toDeployMessage(response) {
  return response?.deployments?.[0]?.message || DEPLOY_QUEUED_MESSAGE;
}

async function runPool(items, size, work) {
  const queue = [...items];
  const workers = Array.from(
    {length: Math.min(size, queue.length)},
    async () => {
      while (queue.length > 0) {
        await work(queue.shift());
      }
    },
  );
  await Promise.all(workers);
}

export function createUpdateChecker({
  listContainers,
  readRepoDigests,
  readConfiguredImage,
  pullImage,
  deploy,
  verifyToken,
  readServices,
  readRecords,
  writeRecord,
  writeTokenError,
  now = Date.now,
  pullLimit = PULL_LIMIT,
  deployLimit = DEPLOY_LIMIT,
  onError = () => {},
}) {
  const checkingKeys = new Set();
  const deploySemaphore = new Semaphore(deployLimit);
  const deploysInFlight = new Map();

  function record(key, at, result, message = '') {
    return writeRecord(key, {
      checkedAt: new Date(at).toISOString(),
      result,
      message,
    });
  }

  async function settle(key, at, result, message) {
    try {
      await record(key, at, result, message);
    } finally {
      checkingKeys.delete(key);
    }
  }

  async function findTokenError() {
    try {
      return describeTokenCheck(await verifyToken());
    } catch (error) {
      return error.message;
    }
  }

  function deployOnce(uuid) {
    if (!deploysInFlight.has(uuid)) {
      const run = async () => {
        await deploySemaphore.acquire();
        try {
          return await deploy(uuid);
        } finally {
          deploySemaphore.release();
        }
      };
      deploysInFlight.set(
        uuid,
        run().finally(() => deploysInFlight.delete(uuid)),
      );
    }
    return deploysInFlight.get(uuid);
  }

  async function resolveReference(container) {
    try {
      return (await readConfiguredImage(container.id)) || container.image;
    } catch {
      return container.image;
    }
  }

  async function checkImage(reference, candidates, at, outdated) {
    try {
      const latestId = await pullImage(reference);
      await Promise.all(
        candidates.map(candidate => {
          if (candidate.imageIds.some(imageId => imageId !== latestId)) {
            outdated.push(candidate);
            return record(
              candidate.key,
              at,
              CheckResult.OUTDATED,
              NEWER_IMAGE_MESSAGE,
            );
          }
          return settle(candidate.key, at, CheckResult.UP_TO_DATE);
        }),
      );
    } catch (error) {
      await Promise.all(
        candidates.map(candidate =>
          settle(candidate.key, at, CheckResult.ERROR, error.message),
        ),
      );
    }
  }

  async function deployResource(uuid, candidates, at) {
    let result = CheckResult.DEPLOY_QUEUED;
    let message;
    try {
      message = toDeployMessage(await deployOnce(uuid));
    } catch (error) {
      result = CheckResult.ERROR;
      message = `Newer image found, but the deploy failed: ${error.message}`;
    }
    await Promise.all(
      candidates.map(candidate => settle(candidate.key, at, result, message)),
    );
  }

  async function checkServices(containers, at) {
    for (const container of containers) {
      checkingKeys.add(container.key);
    }
    try {
      const tokenError = await findTokenError();
      await writeTokenError(
        tokenError
          ? {at: new Date(at).toISOString(), message: tokenError}
          : null,
      );
      if (tokenError) {
        return;
      }
      const candidates = await Promise.all(
        containers.map(async container => ({
          ...container,
          reference: await resolveReference(container),
        })),
      );
      const outdated = [];
      await runPool(
        Object.entries(groupByImage(candidates)),
        pullLimit,
        ([reference, group]) => checkImage(reference, group, at, outdated),
      );
      await Promise.all(
        Object.entries(groupByResource(outdated)).map(([uuid, group]) =>
          deployResource(uuid, group, at),
        ),
      );
    } finally {
      for (const container of containers) {
        checkingKeys.delete(container.key);
      }
    }
  }

  async function checkOne(key, at) {
    const [containers, repoDigests] = await Promise.all([
      listContainers(),
      readRepoDigests(),
    ]);
    const container = collectServices(containers).find(
      item => item.key === key,
    );
    if (!container) {
      return record(key, at, CheckResult.ERROR, NOT_RUNNING_MESSAGE);
    }
    if (isLockedContainer(container, repoDigests)) {
      return record(key, at, CheckResult.ERROR, BUILT_LOCALLY_MESSAGE);
    }
    return checkServices([container], at);
  }

  return {
    isChecking(key) {
      return checkingKeys.has(key);
    },

    async runScheduled() {
      const at = now();
      const [containers, repoDigests, services, records] = await Promise.all([
        listContainers(),
        readRepoDigests(),
        readServices(),
        readRecords(),
      ]);
      const due = selectDueServices({
        containers,
        repoDigests,
        services,
        records,
        now: at,
        checkingKeys,
      });
      if (due.length > 0) {
        await checkServices(due, at);
      }
      return due.length;
    },

    checkNow(key) {
      if (checkingKeys.has(key)) {
        return {isStarted: false, done: Promise.resolve()};
      }
      checkingKeys.add(key);
      const done = checkOne(key, now())
        .catch(error => {
          onError(error);
          return record(key, now(), CheckResult.ERROR, error.message).catch(
            onError,
          );
        })
        .finally(() => checkingKeys.delete(key));
      return {isStarted: true, done};
    },
  };
}
