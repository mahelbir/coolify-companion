import {groupBy, partition, Semaphore, uniq, uniqBy} from 'es-toolkit';
import {describeTokenCheck} from '../../lib/coolify.js';
import {groupResources} from '../../lib/docker.js';
import {parseImageReference} from '../../lib/image-reference.js';
import {hasDigest, ImageOrigin, isBuiltByCoolify} from './images.js';
import {isDue} from './schedule.js';
import {toTagListUrl} from './registry-tags.js';
import {isServiceExcluded} from './settings-schema.js';
import {CheckResult, TagCheckResult} from './state-schema.js';
import {checkTagVersion, hasTagVersion} from './tags.js';

export const REGISTRY_LIMIT = 4;
export const DEPLOY_LIMIT = 3;
const DEPLOY_QUEUED_MESSAGE = 'Deploy queued.';
const NEWER_IMAGE_MESSAGE = 'Newer image found.';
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

function wasCheckedBefore(record, imageId) {
  if (!record) {
    return false;
  }
  return record.checkedImageIds?.includes(imageId) ?? true;
}

export function isLockedContainer(container, {imageOrigins, record}) {
  const origin = imageOrigins.get(container.imageId);
  const isRegistryImage =
    origin === ImageOrigin.REGISTRY ||
    (origin === ImageOrigin.UNKNOWN &&
      wasCheckedBefore(record, container.imageId));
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
            deployDigests: record?.deployDigests ?? [],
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

function describeFailures(failures) {
  return failures
    .map(({reference, message}) => `${reference}: ${message}`)
    .join('\n');
}

async function runLimited(semaphore, work) {
  await semaphore.acquire();
  try {
    return await work();
  } finally {
    semaphore.release();
  }
}

export function createUpdateChecker({
  listContainers,
  listAllContainers = listContainers,
  readImageOrigins,
  readImageDigests,
  readConfiguredImage,
  readRegistryDigest,
  listRegistryTags,
  pullImage,
  deploy,
  verifyToken,
  readResources,
  writeResourceSettings,
  readRecords,
  writeRecord,
  writeTokenError,
  now = Date.now,
  registryLimit = REGISTRY_LIMIT,
  deployLimit = DEPLOY_LIMIT,
  onError = () => {},
}) {
  const checkingKeys = new Set();
  const registrySemaphore = new Semaphore(registryLimit);
  const deploySemaphore = new Semaphore(deployLimit);
  const deploysInFlight = new Map();

  function record(
    key,
    at,
    result,
    {message = '', deployDigests = [], checkedImageIds, tagChecks} = {},
  ) {
    return writeRecord(key, {
      checkedAt: new Date(at).toISOString(),
      result,
      message,
      deployDigests,
      ...(checkedImageIds && {checkedImageIds}),
      ...(tagChecks && {tagChecks}),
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
      deploysInFlight.set(
        uuid,
        runLimited(deploySemaphore, () => deploy(uuid)).finally(() =>
          deploysInFlight.delete(uuid),
        ),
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

  async function readRunningDigests(service) {
    try {
      return {
        runningRepoDigests: await Promise.all(
          service.imageIds.map(imageId => readImageDigests(imageId)),
        ),
      };
    } catch (error) {
      return {runningError: error.message};
    }
  }

  async function readLatestDigests(candidates) {
    const outcomes = new Map();
    await Promise.all(
      uniq(candidates.map(({reference}) => reference)).map(async reference => {
        try {
          outcomes.set(reference, {
            latestDigest: await runLimited(registrySemaphore, () =>
              readRegistryDigest(reference),
            ),
          });
        } catch (error) {
          outcomes.set(reference, {error: error.message});
        }
      }),
    );
    return outcomes;
  }

  async function readTagChecks(candidates) {
    const [versionedReferences, unversionedReferences] = partition(
      uniq(candidates.map(({reference}) => reference)),
      reference => hasTagVersion(parseImageReference(reference).tag),
    );
    const tagChecks = new Map(
      unversionedReferences.map(reference => [
        reference,
        {result: TagCheckResult.INCOMPARABLE, tag: '', message: ''},
      ]),
    );
    await Promise.all(
      Object.values(
        groupBy(versionedReferences, reference => toTagListUrl(reference).href),
      ).map(async group => {
        try {
          const registryTags = await runLimited(registrySemaphore, () =>
            listRegistryTags(group[0]),
          );
          for (const reference of group) {
            tagChecks.set(reference, {
              ...checkTagVersion(
                parseImageReference(reference).tag,
                registryTags,
              ),
              message: '',
            });
          }
        } catch (error) {
          for (const reference of group) {
            tagChecks.set(reference, {
              result: TagCheckResult.ERROR,
              tag: '',
              message: error.message,
            });
          }
        }
      }),
    );
    return tagChecks;
  }

  function createRunPuller() {
    const pulls = new Map();
    return reference => {
      if (!pulls.has(reference)) {
        pulls.set(
          reference,
          pullImage(reference).then(
            pulledId => ({reference, pulledId}),
            error => ({reference, message: error.message}),
          ),
        );
      }
      return pulls.get(reference);
    };
  }

  async function settleResource(
    resource,
    candidates,
    {outcomes, tagChecks, at, pull},
  ) {
    const failures = [];
    const newerImages = [];
    for (const candidate of candidates) {
      const {latestDigest, error} = outcomes.get(candidate.reference);
      const failure = error ?? candidate.runningError;
      if (failure !== undefined) {
        failures.push({reference: candidate.reference, message: failure});
      } else if (
        candidate.runningRepoDigests.some(
          repoDigests => !hasDigest(repoDigests, latestDigest),
        )
      ) {
        newerImages.push({
          reference: candidate.reference,
          digest: latestDigest,
          imageIds: candidate.imageIds,
        });
      }
    }
    const isDeployPending =
      resource.isDeployCheck === true &&
      newerImages.length > 0 &&
      newerImages.every(({digest}) => resource.deployDigests.includes(digest));
    const failureMessage = describeFailures(
      uniqBy(failures, ({reference}) => reference),
    );
    const checkedImageIds = uniq(
      candidates.flatMap(candidate => candidate.imageIds),
    );
    const resourceTagChecks = uniq(
      candidates.map(({reference}) => reference),
    ).map(image => ({image, ...tagChecks.get(image)}));
    const save = (result, options = {}) =>
      record(resource.key, at, result, {
        ...options,
        checkedImageIds,
        tagChecks: resourceTagChecks,
      });
    if (isDeployPending) {
      return save(CheckResult.OUTDATED, {
        message: joinMessages(DEPLOY_PENDING_MESSAGE, failureMessage),
      });
    }
    const pulls = await Promise.all(
      uniq(newerImages.map(({reference}) => reference)).map(pull),
    );
    const pullFailures = pulls.filter(({message}) => message !== undefined);
    if (pullFailures.length > 0) {
      return save(CheckResult.ERROR, {
        message: joinMessages(
          NEWER_IMAGE_MESSAGE,
          describeFailures(pullFailures),
          failureMessage,
        ),
      });
    }
    const pulledIds = new Map(
      pulls.map(({reference, pulledId}) => [reference, pulledId]),
    );
    const deployedImages = newerImages.filter(({reference, imageIds}) =>
      imageIds.some(id => id !== pulledIds.get(reference)),
    );
    if (deployedImages.length > 0) {
      let result = CheckResult.DEPLOY_QUEUED;
      let message;
      try {
        message = toDeployMessage(await deployOnce(resource.project));
      } catch (error) {
        result = CheckResult.ERROR;
        message = `Newer image found, but the deploy failed: ${error.message}`;
      }
      return save(result, {
        message: joinMessages(message, failureMessage),
        deployDigests:
          result === CheckResult.DEPLOY_QUEUED
            ? uniq(deployedImages.map(({digest}) => digest))
            : [],
      });
    }
    if (failures.length > 0) {
      return save(CheckResult.ERROR, {message: failureMessage});
    }
    return save(CheckResult.UP_TO_DATE);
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
          resource.services.map(async service => {
            const [running, reference] = await Promise.all([
              readRunningDigests(service),
              resolveReference(service),
            ]);
            return {
              ...service,
              ...running,
              resourceKey: resource.key,
              reference,
            };
          }),
        ),
      );
      const [outcomes, tagChecks] = await Promise.all([
        readLatestDigests(candidates),
        readTagChecks(candidates),
      ]);
      const byResource = groupBy(candidates, ({resourceKey}) => resourceKey);
      const pull = createRunPuller();
      await Promise.all(
        resources.map(resource =>
          settleResource(resource, byResource[resource.key], {
            outcomes,
            tagChecks,
            at,
            pull,
          }),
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

  async function listContainersWithOrigins() {
    const containers = await listContainers();
    return {containers, imageOrigins: await readImageOrigins(containers)};
  }

  async function checkOne(key, at) {
    const [{containers, imageOrigins}, resources, records] = await Promise.all([
      listContainersWithOrigins(),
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
      const [{containers, imageOrigins}, saved, records] = await Promise.all([
        listContainersWithOrigins(),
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
