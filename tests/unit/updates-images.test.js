import {PassThrough} from 'node:stream';
import {delay} from 'es-toolkit';
import {describe, expect, it} from 'vitest';
import {
  createImagePuller,
  ImageOrigin,
  isBuiltByCoolify,
  listImageOrigins,
  toImageOrigin,
} from '../../src/features/updates/images.js';

function createFakeDocker({events = {}, waitMs = 5} = {}) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  return {
    calls,
    get maxActive() {
      return maxActive;
    },
    async pull(reference, opts, callback, auth) {
      const stream = new PassThrough();
      calls.push({reference, auth, signal: opts.abortSignal, stream});
      active += 1;
      maxActive = Math.max(maxActive, active);
      const timer = setTimeout(() => {
        for (const event of events[reference] ?? [{status: 'Done'}]) {
          stream.write(`${JSON.stringify(event)}\n`);
        }
        active -= 1;
        stream.end();
      }, waitMs);
      stream.once('close', () => {
        if (stream.destroyed && !stream.writableEnded) {
          clearTimeout(timer);
          active -= 1;
        }
      });
      return stream;
    },
    getImage(reference) {
      return {inspect: async () => ({Id: `sha256:${reference}`})};
    },
    modem: {
      followProgress(stream, onFinished) {
        const output = [];
        let buffer = '';
        stream.on('data', chunk => {
          buffer += chunk.toString();
        });
        stream.on('end', () => {
          for (const line of buffer.split('\n').filter(Boolean)) {
            output.push(JSON.parse(line));
          }
          onFinished(null, output);
        });
      },
    },
  };
}

describe('toImageOrigin', () => {
  it('tells a pulled image from a local build', () => {
    expect(
      toImageOrigin({RepoTags: ['nginx:1'], RepoDigests: ['nginx@sha256:1']}),
    ).toBe(ImageOrigin.REGISTRY);
    expect(toImageOrigin({RepoTags: [], RepoDigests: ['nginx@sha256:1']})).toBe(
      ImageOrigin.REGISTRY,
    );
    expect(toImageOrigin({RepoTags: ['app:latest'], RepoDigests: []})).toBe(
      ImageOrigin.LOCAL,
    );
  });

  it('leaves an image without a tag or a digest unknown', () => {
    expect(toImageOrigin({RepoTags: [], RepoDigests: []})).toBe(
      ImageOrigin.UNKNOWN,
    );
    expect(toImageOrigin({})).toBe(ImageOrigin.UNKNOWN);
  });
});

describe('listImageOrigins', () => {
  it('maps every image to its origin', async () => {
    const docker = {
      listImages: async () => [
        {
          Id: 'sha256:pulled',
          RepoTags: ['nginx:1'],
          RepoDigests: ['nginx@sha256:1'],
        },
        {Id: 'sha256:moved', RepoTags: [], RepoDigests: []},
        {Id: 'sha256:local', RepoTags: ['app:latest'], RepoDigests: []},
      ],
    };
    expect(await listImageOrigins(docker)).toEqual(
      new Map([
        ['sha256:pulled', ImageOrigin.REGISTRY],
        ['sha256:moved', ImageOrigin.UNKNOWN],
        ['sha256:local', ImageOrigin.LOCAL],
      ]),
    );
  });
});

describe('isBuiltByCoolify', () => {
  const PROJECT = 'k8s0w4o4cgc0kk4g';

  it('locks the images Coolify builds for a resource', () => {
    expect(isBuiltByCoolify(`${PROJECT}:latest`, PROJECT)).toBe(true);
    expect(isBuiltByCoolify(`${PROJECT}:3f2a1c9`, PROJECT)).toBe(true);
    expect(isBuiltByCoolify(`${PROJECT}-web:latest`, PROJECT)).toBe(true);
  });

  it('leaves registry images and other resources alone', () => {
    expect(isBuiltByCoolify('nginx:1.29', PROJECT)).toBe(false);
    expect(isBuiltByCoolify(`ghcr.io/acme/${PROJECT}x:1`, PROJECT)).toBe(false);
    expect(isBuiltByCoolify('other:latest', PROJECT)).toBe(false);
    expect(isBuiltByCoolify(`${PROJECT}:latest`, '')).toBe(false);
  });
});

describe('createImagePuller', () => {
  it('pulls a reference once while it is in flight', async () => {
    const docker = createFakeDocker();
    const puller = createImagePuller({
      docker,
      limit: 2,
      readDockerConfig: async () => null,
    });
    const ids = await Promise.all([puller.pull('a'), puller.pull('a')]);
    expect(ids).toEqual(['sha256:a', 'sha256:a']);
    expect(docker.calls).toHaveLength(1);
  });

  it('runs at most the limit of pulls at the same time', async () => {
    const docker = createFakeDocker({waitMs: 10});
    const puller = createImagePuller({
      docker,
      limit: 2,
      readDockerConfig: async () => null,
    });
    await Promise.all(['a', 'b', 'c', 'd', 'e'].map(ref => puller.pull(ref)));
    expect(docker.calls).toHaveLength(5);
    expect(docker.maxActive).toBe(2);
  });

  it('fails on an error event in the pull output', async () => {
    const docker = createFakeDocker({
      events: {a: [{errorDetail: {message: 'denied'}, error: 'denied'}]},
    });
    const puller = createImagePuller({
      docker,
      limit: 1,
      readDockerConfig: async () => null,
    });
    await expect(puller.pull('a')).rejects.toThrow('Pull failed for a: denied');
  });

  it('sends registry credentials when the Docker config has them', async () => {
    const docker = createFakeDocker();
    const puller = createImagePuller({
      docker,
      limit: 1,
      readDockerConfig: async () => ({
        auths: {'ghcr.io': {auth: Buffer.from('u:p').toString('base64')}},
      }),
    });
    await puller.pull('ghcr.io/org/app');
    expect(docker.calls[0].auth).toEqual({
      username: 'u',
      password: 'p',
      serveraddress: 'ghcr.io',
    });
  });

  it('gives up on a pull that takes too long', async () => {
    const docker = createFakeDocker({waitMs: 50});
    const puller = createImagePuller({
      docker,
      limit: 1,
      readDockerConfig: async () => null,
      timeoutMs: 5,
    });
    await expect(puller.pull('slow')).rejects.toThrow();
    expect(docker.calls[0].stream.destroyed).toBe(true);
    expect(docker.calls[0].signal.aborted).toBe(true);
    await delay(60);
  });

  it('stops timed-out pulls before starting more than the limit', async () => {
    const docker = createFakeDocker({waitMs: 50});
    const puller = createImagePuller({
      docker,
      limit: 2,
      readDockerConfig: async () => null,
      timeoutMs: 5,
    });
    const results = await Promise.allSettled(
      ['a', 'b', 'c', 'd'].map(ref => puller.pull(ref)),
    );
    expect(results.every(result => result.status === 'rejected')).toBe(true);
    expect(docker.calls).toHaveLength(4);
    expect(docker.calls.every(call => call.stream.destroyed)).toBe(true);
    expect(docker.maxActive).toBe(2);
    await delay(60);
  });
});
