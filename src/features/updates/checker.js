import {groupBy, Semaphore, uniq, uniqBy} from 'es-toolkit';
import {describeTokenCheck} from '../../lib/coolify.js';
import {groupResources} from '../../lib/docker.js';
import {ImageOrigin, isBuiltByCoolify} from './images.js';
import {isDue} from './schedule.js';
import {isServiceExcluded} from './settings-schema.js';
import {CheckResult} from './state-schema.js';

export const PULL_LIMIT = 2;
export const DEPLOY_LIMIT = 3;
const DEPLOY_QUEUED_MESSAGE = 'Deploy queued.';
const DEPLOY_PENDING_MESSAGE =
  'The redeploy has not started the newer image yet. A later check redeploys again.';
const NOT_RUNNING_MESSAGE = 'The resource is not running.';
const NOTHING_TO_CHECK_MESSAGE =
  'No image of this resource can be checked: each one is built locally or left out.';
const PULL_REQUEST_ID_LABEL = 'coolify.pullRequestId';
const IMAGE_ID_PATTERN = /^sha256:[0-9a-f]{64}$/;

export async function withConfiguredImages(containers, readConfiguredImage) {
  return Promise.all(
    containers.map(async container => {
      if (!IMAGE_ID_PATTERN.test(container.image)) {
        return container;
      }
      const image = await readConfiguredImage(container.id);
      return image ? {...container, image} : container;
    }),
  );
}

export function isPreviewContainer(container) {
  return Number(container.labels?.[PULL_REQUEST_ID_LABEL] || 0) !== 0;
}

export function collectResources(containers) {
  return groupResources(
    containers.filter(container => !isPreviewContainer(container)),
  ).map(resource => ({
    ...resource,
    services: Object.values(
      groupBy(resource.containers, container => container.service),
    ).map(group => ({
      ...group[0],
      imageIds: uniq(group.map(container => container.imageId)),
    })),
  }));
}

export function isLockedContainer(container, {imageOrigins, record}) {
  const origin = imageOrigins.get(container.imageId);
  const isRegistryImage =
    origin === ImageOrigin.REGISTRY ||
    (origin === ImageOrigin.UNKNOWN &&
      (record?.checkedImageIds ?? []).includes(container.imageId));
  return (
    !isRegistryImage || isBuiltByCoolify(container.image, container.project)
  );
}

export function selectCheckedServices(
  resource,
  {setting, imageOrigins, record},
) {
  return resource.services.filter(
    service =>
      !isServiceExcluded(setting, service.service) &&
      !isLockedContainer(service, {imageOrigins, record}),
  );
}

export function selectDueResources({
  containers,
  imageOrigins,
  resources,
  records,
  now,
  checkingKeys = new Set(),
}) {
  return collectResources(containers).flatMap(resource => {
    const setting = resources[resource.key];
    if (setting?.isEnabled !== true || checkingKeys.has(resource.key)) {
      return [];
    }
    const record = records[resource.key];
    const services = selectCheckedServices(resource, {
      setting,
      imageOrigins,
      record,
    });
    const isResourceDue = isDue({record, interval: setting.interval, now});
    const isDeployCheck = record?.result === CheckResult.DEPLOY_QUEUED;
    return services.length > 0 && isResourceDue
      ? [
          {
            ...resource,
            services,
            isDeployCheck,
            deployImageIds: record?.deployImageIds ?? [],
          },
        ]
      : [];
  });
}

function toDeployMessage(response) {
  return response?.deployments?.[0]?.message || DEPLOY_QUEUED_MESSAGE;
}

function joinMessages(...messages) {
  return messages.filter(Boolean).join('\n');
}

function describePullErrors(failures) {
  return failures
    .map(({reference, message}) =>
      failures.length > 1 ? `${reference}: ${message}` : message,
    )
    .join('\n');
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
  listAllContainers = listContainers,
  readImageOrigins,
  readConfiguredImage,
  pullImage,
  deploy,
  verifyToken,
  readResources,
  writeResourceSettings,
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

  function record(
    key,
    at,
    result,
    {message = '', deployImageIds = [], checkedImageIds} = {},
  ) {
    return writeRecord(key, {
      checkedAt: new Date(at).toISOString(),
      result,
      message,
      deployImageIds,
      ...(checkedImageIds && {checkedImageIds}),
    });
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

  async function pullLatest(candidates) {
    const outcomes = new Map();
    await runPool(
      Object.entries(groupBy(candidates, candidate => candidate.reference)),
      pullLimit,
      async ([reference]) => {
        try {
          outcomes.set(reference, {latestId: await pullImage(reference)});
        } catch (error) {
          outcomes.set(reference, {error: error.message});
        }
      },
    );
    return outcomes;
  }

  async function settleResource(resource, candidates, outcomes, at) {
    const failures = [];
    const newerImageIds = [];
    for (const candidate of candidates) {
      const outcome = outcomes.get(candidate.reference);
      if (outcome.error !== undefined) {
        failures.push({reference: candidate.reference, message: outcome.error});
      } else if (candidate.imageIds.some(id => id !== outcome.latestId)) {
        newerImageIds.push(outcome.latestId);
      }
    }
    const isOutdated = newerImageIds.length > 0;
    const isDeployPending =
      resource.isDeployCheck === true &&
      newerImageIds.every(id => resource.deployImageIds.includes(id));
    const pullErrors = describePullErrors(
      uniqBy(failures, ({reference}) => reference),
    );
    const checkedImageIds = uniq(
      candidates.flatMap(candidate => candidate.imageIds),
    );
    if (isOutdated && isDeployPending) {
      return record(resource.key, at, CheckResult.OUTDATED, {
        message: joinMessages(DEPLOY_PENDING_MESSAGE, pullErrors),
        checkedImageIds,
      });
    }
    if (isOutdated) {
      let result = CheckResult.DEPLOY_QUEUED;
      let message;
      try {
        message = toDeployMessage(await deployOnce(resource.project));
      } catch (error) {
        result = CheckResult.ERROR;
        message = `Newer image found, but the deploy failed: ${error.message}`;
      }
      return record(resource.key, at, result, {
        message: joinMessages(message, pullErrors),
        deployImageIds:
          result === CheckResult.DEPLOY_QUEUED ? uniq(newerImageIds) : [],
        checkedImageIds,
      });
    }
    if (failures.length > 0) {
      return record(resource.key, at, CheckResult.ERROR, {
        message: pullErrors,
        checkedImageIds,
      });
    }
    return record(resource.key, at, CheckResult.UP_TO_DATE, {checkedImageIds});
  }

  async function checkResources(resources, at) {
    for (const resource of resources) {
      checkingKeys.add(resource.key);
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
        resources.flatMap(resource =>
          resource.services.map(async service => ({
            ...service,
            resourceKey: resource.key,
            reference: await resolveReference(service),
          })),
        ),
      );
      const outcomes = await pullLatest(candidates);
      const byResource = groupBy(candidates, ({resourceKey}) => resourceKey);
      await Promise.all(
        resources.map(resource =>
          settleResource(resource, byResource[resource.key], outcomes, at),
        ),
      );
    } finally {
      for (const resource of resources) {
        checkingKeys.delete(resource.key);
      }
    }
  }

  async function settleOnlyServices(saved) {
    if (!Object.values(saved).some(setting => setting?.onlyServices)) {
      return saved;
    }
    const patches = collectResources(await listAllContainers()).flatMap(
      resource => {
        const setting = saved[resource.key];
        if (!setting?.onlyServices) {
          return [];
        }
        const excludedServices = uniq([
          ...setting.excludedServices,
          ...resource.serviceNames.filter(
            service => !setting.onlyServices.includes(service),
          ),
        ]);
        return [[resource.key, {excludedServices, onlyServices: null}]];
      },
    );
    await Promise.all(
      patches.map(([key, patch]) => writeResourceSettings(key, patch)),
    );
    return {
      ...saved,
      ...Object.fromEntries(
        patches.map(([key, patch]) => [key, {...saved[key], ...patch}]),
      ),
    };
  }

  async function checkOne(key, at) {
    const [containers, imageOrigins, resources, records] = await Promise.all([
      listContainers(),
      readImageOrigins(),
      readResources(),
      readRecords(),
    ]);
    const resource = collectResources(containers).find(
      item => item.key === key,
    );
    if (!resource) {
      return record(key, at, CheckResult.ERROR, {
        message: NOT_RUNNING_MESSAGE,
      });
    }
    const services = selectCheckedServices(resource, {
      setting: resources[key],
      imageOrigins,
      record: records[key],
    });
    if (services.length === 0) {
      return record(key, at, CheckResult.ERROR, {
        message: NOTHING_TO_CHECK_MESSAGE,
      });
    }
    return checkResources([{...resource, services}], at);
  }

  return {
    isChecking(key) {
      return checkingKeys.has(key);
    },

    async runScheduled() {
      const at = now();
      const [containers, imageOrigins, saved, records] = await Promise.all([
        listContainers(),
        readImageOrigins(),
        readResources(),
        readRecords(),
      ]);
      const resources = await settleOnlyServices(saved);
      const due = selectDueResources({
        containers,
        imageOrigins,
        resources,
        records,
        now: at,
        checkingKeys,
      });
      if (due.length > 0) {
        await checkResources(due, at);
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
          return record(key, now(), CheckResult.ERROR, {
            message: error.message,
          }).catch(onError);
        })
        .finally(() => checkingKeys.delete(key));
      return {isStarted: true, done};
    },
  };
}
