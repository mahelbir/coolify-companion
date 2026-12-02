import {finished} from 'node:stream/promises';
import {Semaphore, withTimeout} from 'es-toolkit';
import {toImageRepository} from '../../lib/image-reference.js';
import {findRegistryAuth} from './registry-auth.js';

export const PULL_TIMEOUT_MS = 30 * 60 * 1000;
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

function followPull(docker, stream) {
  return new Promise((resolve, reject) => {
    docker.modem.followProgress(stream, (error, output) =>
      error ? reject(error) : resolve(output ?? []),
    );
  });
}

function toPullError(reference, output) {
  const failure = output.find(event => event?.error || event?.errorDetail);
  if (!failure) {
    return null;
  }
  const reason = failure.errorDetail?.message ?? failure.error;
  return new Error(`Pull failed for ${reference}: ${reason}`);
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
      const error = toPullError(reference, output);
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
