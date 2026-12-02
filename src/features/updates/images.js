import {finished} from 'node:stream/promises';
import {Semaphore, uniqBy, withTimeout} from 'es-toolkit';
import {toImageRepository} from '../../lib/image-reference.js';
import {findRegistryAuth} from './registry-auth.js';

export const PULL_LIMIT = 2;
export const PULL_TIMEOUT_MS = 30 * 60 * 1000;
export const REGISTRY_TIMEOUT_MS = 60 * 1000;
const COMPOSE_IMAGE_SEPARATOR = '-';

export const ImageOrigin = Object.freeze({
  REGISTRY: 'registry',
  LOCAL: 'local',
  UNKNOWN: 'unknown',
});

export function toImageOrigin(image) {
  if ((image.RepoDigests ?? []).length > 0) {
    return ImageOrigin.REGISTRY;
  }
  return (image.RepoTags ?? []).length > 0
    ? ImageOrigin.LOCAL
    : ImageOrigin.UNKNOWN;
}

export function isBuiltByCoolify(reference, project) {
  if (!project) {
    return false;
  }
  const repository = toImageRepository(reference);
  return (
    repository === project ||
    repository.startsWith(`${project}${COMPOSE_IMAGE_SEPARATOR}`)
  );
}

export async function listImageOrigins(docker) {
  const images = await docker.listImages();
  return new Map(images.map(image => [image.Id, toImageOrigin(image)]));
}

export async function resolveImageOrigins({
  imageOrigins,
  containers,
  inspectImage,
}) {
  const untagged = uniqBy(
    containers.filter(
      container => imageOrigins.get(container.imageId) === ImageOrigin.UNKNOWN,
    ),
    container => container.imageId,
  );
  const resolved = await Promise.all(
    untagged.map(async container => {
      try {
        const image = await inspectImage(container.image);
        return [[container.imageId, toImageOrigin(image)]];
      } catch {
        return [];
      }
    }),
  );
  return new Map([...imageOrigins, ...resolved.flat()]);
}

export function hasDigest(repoDigests, digest) {
  return repoDigests.some(repoDigest => repoDigest.endsWith(`@${digest}`));
}

export async function readRegistryDigest(
  {docker, readDockerConfig, timeoutMs = REGISTRY_TIMEOUT_MS},
  reference,
) {
  const authconfig =
    findRegistryAuth(await readDockerConfig(), reference) ?? undefined;
  let distribution;
  try {
    distribution = await withTimeout(
      () => docker.getImage(reference).distribution({authconfig}),
      timeoutMs,
    );
  } catch (error) {
    const reason = String(error.json?.message ?? error.message)
      .trim()
      .replace(/\s+/g, ' ');
    throw new Error(`Registry check failed: ${reason}`, {cause: error});
  }
  const digest = distribution?.Descriptor?.digest;
  if (!digest) {
    throw new Error('The registry gave no digest');
  }
  return digest;
}

function followPull(docker, stream) {
  return new Promise((resolve, reject) => {
    docker.modem.followProgress(stream, (error, output) =>
      error ? reject(error) : resolve(output ?? []),
    );
  });
}

function toPullError(output) {
  const failure = output.find(event => event?.error || event?.errorDetail);
  if (!failure) {
    return null;
  }
  const reason = failure.errorDetail?.message ?? failure.error;
  return new Error(`Pull failed: ${reason}`);
}

export function createImagePuller({
  docker,
  limit,
  readDockerConfig,
  timeoutMs = PULL_TIMEOUT_MS,
}) {
  const semaphore = new Semaphore(limit);
  const inFlight = new Map();

  async function pullWithin(reference, auth) {
    const controller = new AbortController();
    let stream = null;
    try {
      return await withTimeout(async () => {
        stream = await docker.pull(
          reference,
          {abortSignal: controller.signal},
          undefined,
          auth ?? undefined,
        );
        if (controller.signal.aborted) {
          stream.destroy();
        }
        return followPull(docker, stream);
      }, timeoutMs);
    } catch (error) {
      controller.abort();
      if (stream) {
        stream.destroy();
        await finished(stream).catch(() => {});
      }
      throw error;
    }
  }

  async function pullOnce(reference) {
    await semaphore.acquire();
    try {
      const auth = findRegistryAuth(await readDockerConfig(), reference);
      const output = await pullWithin(reference, auth);
      const error = toPullError(output);
      if (error) {
        throw error;
      }
      const image = await docker.getImage(reference).inspect();
      return image.Id;
    } finally {
      semaphore.release();
    }
  }

  return {
    get activeCount() {
      return limit - semaphore.available;
    },
    pull(reference) {
      if (!inFlight.has(reference)) {
        inFlight.set(
          reference,
          pullOnce(reference).finally(() => inFlight.delete(reference)),
        );
      }
      return inFlight.get(reference);
    },
  };
}
