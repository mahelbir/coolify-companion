import {PassThrough} from 'node:stream';
import {delay} from 'es-toolkit';
import {describe, expect, it} from 'vitest';
import {
  createImagePuller,
  hasDigest,
  ImageOrigin,
  isBuiltByCoolify,
  listImageOrigins,
  readRegistryDigest,
  resolveImageOrigins,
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
    await expect(puller.pull('a')).rejects.toThrow(/^Pull failed: denied$/);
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

function createRegistryDocker(answer) {
  const calls = [];
  return {
    calls,
    getImage(reference) {
      return {
        async distribution(opts) {
          calls.push({reference, opts});
          return answer(reference);
        },
      };
    },
  };
}

describe('resolveImageOrigins', () => {
  it('judges an image without a tag by what its configured tag points at now', async () => {
    const inspected = [];
    const images = {
      'web:1': {RepoTags: ['web:1'], RepoDigests: ['web@sha256:new']},
      'app:latest': {RepoTags: ['app:latest'], RepoDigests: []},
    };
    const imageOrigins = await resolveImageOrigins({
      imageOrigins: new Map([
        ['sha256:moved', ImageOrigin.UNKNOWN],
        ['sha256:rebuilt', ImageOrigin.UNKNOWN],
        ['sha256:pruned', ImageOrigin.UNKNOWN],
        ['sha256:pulled', ImageOrigin.REGISTRY],
      ]),
      containers: [
        {image: 'web:1', imageId: 'sha256:moved'},
        {image: 'web:1', imageId: 'sha256:moved'},
        {image: 'app:latest', imageId: 'sha256:rebuilt'},
        {image: 'gone:1', imageId: 'sha256:pruned'},
        {image: 'nginx:1', imageId: 'sha256:pulled'},
      ],
      inspectImage: async reference => {
        inspected.push(reference);
        if (!images[reference]) {
          throw new Error('no such image');
        }
        return images[reference];
      },
    });
    expect(imageOrigins).toEqual(
      new Map([
        ['sha256:moved', ImageOrigin.REGISTRY],
        ['sha256:rebuilt', ImageOrigin.LOCAL],
        ['sha256:pruned', ImageOrigin.UNKNOWN],
        ['sha256:pulled', ImageOrigin.REGISTRY],
      ]),
    );
    expect(inspected.sort()).toEqual(['app:latest', 'gone:1', 'web:1']);
  });
});

describe('hasDigest', () => {
  it('finds a registry digest among the repo digests of an image', () => {
    const repoDigests = [
      'nginx@sha256:aaa',
      'mirror.example.com/nginx@sha256:bbb',
    ];
    expect(hasDigest(repoDigests, 'sha256:bbb')).toBe(true);
    expect(hasDigest(repoDigests, 'sha256:ccc')).toBe(false);
    expect(hasDigest([], 'sha256:aaa')).toBe(false);
  });
});

describe('readRegistryDigest', () => {
  it('asks the registry for the digest a reference points at, without a pull', async () => {
    const docker = createRegistryDocker(() => ({
      Descriptor: {digest: 'sha256:abc'},
    }));
    const digest = await readRegistryDigest(
      {
        docker,
        readDockerConfig: async () => ({
          auths: {'ghcr.io': {auth: Buffer.from('u:p').toString('base64')}},
        }),
      },
      'ghcr.io/org/app:1',
    );
    expect(digest).toBe('sha256:abc');
    expect(docker.calls).toEqual([
      {
        reference: 'ghcr.io/org/app:1',
        opts: {
          authconfig: {username: 'u', password: 'p', serveraddress: 'ghcr.io'},
        },
      },
    ]);
  });

  it('names the reference and the registry reason when the registry refuses', async () => {
    const refusal = Object.assign(new Error('(HTTP code 403) unexpected'), {
      json: {
        message:
          'errors:\ndenied: requested access to the resource is denied\nunauthorized: authentication required\n',
      },
    });
    const docker = createRegistryDocker(() => Promise.reject(refusal));
    await expect(
      readRegistryDigest({docker, readDockerConfig: async () => null}, 'a'),
    ).rejects.toThrow(
      /^Registry check failed: errors: denied: requested access to the resource is denied unauthorized: authentication required$/,
    );
  });

  it('fails when the registry answers without a digest', async () => {
    const docker = createRegistryDocker(() => ({}));
    await expect(
      readRegistryDigest({docker, readDockerConfig: async () => null}, 'a'),
    ).rejects.toThrow(/^The registry gave no digest$/);
  });

  it('gives up on a registry that does not answer', async () => {
    const docker = createRegistryDocker(() => new Promise(() => {}));
    await expect(
      readRegistryDigest(
        {docker, readDockerConfig: async () => null, timeoutMs: 5},
        'slow',
      ),
    ).rejects.toThrow();
  });
});
