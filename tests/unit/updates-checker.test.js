import {delay} from 'es-toolkit';
import {describe, expect, it} from 'vitest';
import {
  collectResources,
  createUpdateChecker,
  isPreviewContainer,
  selectDueResources,
  withConfiguredImages,
} from '../../src/features/updates/checker.js';
import {ImageOrigin} from '../../src/features/updates/images.js';
import {CheckResult} from '../../src/features/updates/state-schema.js';

const NOW = Date.parse('2026-01-02T00:00:00Z');

function makeContainer(
  project,
  service,
  {image, imageId, pullRequestId, replica = 1} = {},
) {
  const ref = image ?? `${service}:latest`;
  return {
    id: `${project}-${service}-${replica}-id`,
    key: `${project}/${service}`,
    project,
    service,
    image: ref,
    imageId: imageId ?? `sha256:old-${ref}`,
    labels:
      pullRequestId === undefined
        ? {}
        : {'coolify.pullRequestId': String(pullRequestId)},
  };
}

function queuedRecord(deployImageIds) {
  return {
    checkedAt: new Date(NOW - 11 * 60 * 1000).toISOString(),
    result: CheckResult.DEPLOY_QUEUED,
    deployImageIds,
  };
}

function originsFor(containers, {lockedKeys = [], unknownKeys = []} = {}) {
  return new Map(
    containers.map(container => {
      if (lockedKeys.includes(container.key)) {
        return [container.imageId, ImageOrigin.LOCAL];
      }
      if (unknownKeys.includes(container.key)) {
        return [container.imageId, ImageOrigin.UNKNOWN];
      }
      return [container.imageId, ImageOrigin.REGISTRY];
    }),
  );
}

function enableAll(containers, interval = '1d') {
  return Object.fromEntries(
    containers.map(container => [
      container.project,
      {isEnabled: true, interval, excludedServices: []},
    ]),
  );
}

function createHarness({
  containers,
  allContainers = containers,
  lockedKeys = [],
  unknownKeys = [],
  resources = enableAll(containers),
  records = {},
  latestIds = {},
  tokenCheck = {isValid: true, status: 400},
  failPulls = [],
  failDeploys = [],
  waitMs = 0,
  recordWaitMs = 0,
}) {
  const written = {};
  const checkingWhileWritten = {};
  const tokenErrors = [];
  const pulls = [];
  const deploys = [];
  const active = {pulls: 0, deploys: 0, maxPulls: 0, maxDeploys: 0};
  const checker = createUpdateChecker({
    listContainers: async () => containers,
    listAllContainers: async () => allContainers,
    readImageOrigins: async () =>
      originsFor(containers, {lockedKeys, unknownKeys}),
    readConfiguredImage: async id =>
      containers.find(container => container.id === id)?.image,
    pullImage: async reference => {
      pulls.push(reference);
      active.pulls += 1;
      active.maxPulls = Math.max(active.maxPulls, active.pulls);
      await delay(waitMs);
      active.pulls -= 1;
      if (failPulls.includes(reference)) {
        throw new Error(`pull failed: ${reference}`);
      }
      return latestIds[reference] ?? `sha256:old-${reference}`;
    },
    deploy: async uuid => {
      deploys.push(uuid);
      active.deploys += 1;
      active.maxDeploys = Math.max(active.maxDeploys, active.deploys);
      await delay(waitMs);
      active.deploys -= 1;
      if (failDeploys.includes(uuid)) {
        throw new Error('HTTP 500');
      }
      return {deployments: [{message: `${uuid} queued`}]};
    },
    verifyToken: async () => {
      if (tokenCheck instanceof Error) {
        throw tokenCheck;
      }
      return tokenCheck;
    },
    readResources: async () => resources,
    writeResourceSettings: async (key, patch) => {
      resources[key] = {...resources[key], ...patch};
    },
    readRecords: async () => records,
    writeRecord: async (key, record) => {
      await delay(recordWaitMs);
      checkingWhileWritten[key] = checker.isChecking(key);
      written[key] = record;
    },
    writeTokenError: async value => {
      tokenErrors.push(value);
    },
    now: () => NOW,
  });
  return {
    checker,
    written,
    checkingWhileWritten,
    tokenErrors,
    pulls,
    deploys,
    active,
  };
}

describe('selectDueResources', () => {
  const containers = [
    makeContainer('p1', 'web'),
    makeContainer('p1', 'web', {replica: 2}),
    makeContainer('p1', 'worker'),
    makeContainer('p2', 'app'),
    makeContainer('p3', 'built'),
    makeContainer('p4', 'off'),
    makeContainer('p5', 'busy'),
  ];

  it('keeps enabled, due resources with their pullable services', () => {
    const resources = enableAll(containers);
    resources.p4.isEnabled = false;
    const due = selectDueResources({
      containers,
      imageOrigins: originsFor(containers, {lockedKeys: ['p3/built']}),
      resources,
      records: {
        p2: {
          checkedAt: new Date(NOW - 1000).toISOString(),
          result: CheckResult.UP_TO_DATE,
        },
      },
      now: NOW,
      checkingKeys: new Set(['p5']),
    });
    expect(due.map(resource => resource.key)).toEqual(['p1']);
    expect(due[0].services.map(service => service.service)).toEqual([
      'web',
      'worker',
    ]);
  });

  it('leaves out the services a resource excludes', () => {
    const resources = enableAll(containers);
    resources.p1.excludedServices = ['worker'];
    resources.p2.excludedServices = ['app'];
    const due = selectDueResources({
      containers,
      imageOrigins: originsFor(containers),
      resources,
      records: {},
      now: NOW,
    });
    expect(due.find(resource => resource.key === 'p1').services).toHaveLength(
      1,
    );
    expect(due.map(resource => resource.key)).not.toContain('p2');
  });

  it('leaves out pull request previews', () => {
    const previews = [
      makeContainer('p1', 'web', {pullRequestId: 0}),
      makeContainer('p1-pr-7', 'web', {pullRequestId: 7}),
    ];
    const due = selectDueResources({
      containers: previews,
      imageOrigins: originsFor(previews),
      resources: enableAll(previews),
      records: {},
      now: NOW,
    });
    expect(due.map(resource => resource.key)).toEqual(['p1']);
  });
});

describe('collectResources', () => {
  it('keeps one entry per service with every replica image', () => {
    const resources = collectResources([
      makeContainer('p1', 'web', {imageId: 'sha256:a'}),
      makeContainer('p1', 'web', {imageId: 'sha256:b', replica: 2}),
      makeContainer('p1', 'web', {imageId: 'sha256:a', replica: 3}),
      makeContainer('p1', 'db'),
      makeContainer('p2', 'app', {pullRequestId: 3}),
    ]);
    expect(resources).toHaveLength(1);
    expect(resources[0].key).toBe('p1');
    expect(resources[0].services).toHaveLength(2);
    expect(resources[0].services[0]).toMatchObject({
      service: 'web',
      imageIds: ['sha256:a', 'sha256:b'],
    });
  });
});

describe('withConfiguredImages', () => {
  it('names an image shown by its id after its tag moved', async () => {
    const moved = {id: 'c1', image: `sha256:${'a'.repeat(64)}`};
    const named = {id: 'c2', image: 'web:1'};
    const unknown = {id: 'c3', image: `sha256:${'b'.repeat(64)}`};
    const reads = [];
    const containers = await withConfiguredImages(
      [moved, named, unknown],
      async id => {
        reads.push(id);
        return id === 'c1' ? 'ghcr.io/org/web:latest' : null;
      },
    );
    expect(containers.map(container => container.image)).toEqual([
      'ghcr.io/org/web:latest',
      'web:1',
      unknown.image,
    ]);
    expect(reads).toEqual(['c1', 'c3']);
  });
});

describe('isPreviewContainer', () => {
  it('spots a container with a pull request id', () => {
    expect(isPreviewContainer(makeContainer('p', 's'))).toBe(false);
    expect(
      isPreviewContainer(makeContainer('p', 's', {pullRequestId: 0})),
    ).toBe(false);
    expect(
      isPreviewContainer(makeContainer('p', 's', {pullRequestId: 12})),
    ).toBe(true);
  });
});

describe('createUpdateChecker', () => {
  it('pulls each image once, records each resource and deploys the outdated ones', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'shared:1'}),
      makeContainer('p1', 'worker', {image: 'worker:1'}),
      makeContainer('p2', 'app', {image: 'shared:1'}),
      makeContainer('p3', 'db', {image: 'postgres:17'}),
    ];
    const harness = createHarness({
      containers,
      latestIds: {'shared:1': 'sha256:new', 'worker:1': 'sha256:newer'},
    });
    const count = await harness.checker.runScheduled();
    expect(count).toBe(3);
    expect(harness.pulls.sort()).toEqual([
      'postgres:17',
      'shared:1',
      'worker:1',
    ]);
    expect(harness.deploys.sort()).toEqual(['p1', 'p2']);
    expect(harness.written.p3).toMatchObject({
      result: CheckResult.UP_TO_DATE,
      checkedAt: new Date(NOW).toISOString(),
    });
    expect(harness.written.p1).toMatchObject({
      result: CheckResult.DEPLOY_QUEUED,
      message: 'p1 queued',
    });
    expect(harness.tokenErrors).toEqual([null]);
    expect(harness.checker.isChecking('p1')).toBe(false);
  });

  it('never pulls a locked, excluded or disabled service', async () => {
    const containers = [
      makeContainer('p1', 'built'),
      makeContainer('p1', 'db', {image: 'postgres:17'}),
      makeContainer('p2', 'off'),
    ];
    const harness = createHarness({
      containers,
      lockedKeys: ['p1/built'],
      resources: {
        p1: {isEnabled: true, interval: '1d', excludedServices: ['db']},
      },
    });
    expect(await harness.checker.runScheduled()).toBe(0);
    expect(harness.pulls).toEqual([]);
    expect(harness.tokenErrors).toEqual([]);
  });

  it('turns a moved allow-list into exclusions so new services are covered', async () => {
    const resources = {
      p1: {
        isEnabled: true,
        interval: '1d',
        excludedServices: [],
        onlyServices: ['web'],
      },
    };
    const harness = createHarness({
      containers: [
        makeContainer('p1', 'web', {image: 'web:1'}),
        makeContainer('p1', 'db', {image: 'postgres:17'}),
      ],
      resources,
    });
    await harness.checker.runScheduled();
    expect(harness.pulls).toEqual(['web:1']);
    expect(resources.p1).toMatchObject({
      excludedServices: ['db'],
      onlyServices: null,
    });
  });

  it('counts stopped services when it turns an allow-list into exclusions', async () => {
    const resources = {
      p1: {
        isEnabled: true,
        interval: '1d',
        excludedServices: [],
        onlyServices: ['web'],
      },
    };
    const harness = createHarness({
      containers: [makeContainer('p1', 'web', {image: 'web:1'})],
      allContainers: [
        makeContainer('p1', 'web', {image: 'web:1'}),
        makeContainer('p1', 'worker', {image: 'worker:1'}),
      ],
      resources,
    });
    await harness.checker.runScheduled();
    expect(resources.p1).toMatchObject({
      excludedServices: ['worker'],
      onlyServices: null,
    });
  });

  it('skips the run and records the error when the token is rejected', async () => {
    const harness = createHarness({
      containers: [makeContainer('p1', 'web')],
      tokenCheck: {isValid: false, status: 401},
    });
    await harness.checker.runScheduled();
    expect(harness.pulls).toEqual([]);
    expect(harness.written).toEqual({});
    expect(harness.tokenErrors[0]).toMatchObject({
      message: 'Coolify rejected the API token.',
    });
  });

  it('records a missing token as a run error', async () => {
    const harness = createHarness({
      containers: [makeContainer('p1', 'web')],
      tokenCheck: new Error('The Coolify API token is not set.'),
    });
    await harness.checker.runScheduled();
    expect(harness.tokenErrors[0].message).toBe(
      'The Coolify API token is not set.',
    );
  });

  it('records pull and deploy failures per resource', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p1', 'cache', {image: 'redis:7'}),
      makeContainer('p2', 'app', {image: 'app:1'}),
    ];
    const harness = createHarness({
      containers,
      failPulls: ['web:1', 'redis:7'],
      failDeploys: ['p2'],
      latestIds: {'app:1': 'sha256:new'},
    });
    await harness.checker.runScheduled();
    expect(harness.written.p1).toMatchObject({
      result: CheckResult.ERROR,
      message: 'web:1: pull failed: web:1\nredis:7: pull failed: redis:7',
    });
    expect(harness.written.p2.result).toBe(CheckResult.ERROR);
    expect(harness.written.p2.message).toMatch(/deploy failed: HTTP 500/);
  });

  it('deploys a resource with a newer image even when another pull fails', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p1', 'cache', {image: 'redis:7'}),
    ];
    const harness = createHarness({
      containers,
      failPulls: ['redis:7'],
      latestIds: {'web:1': 'sha256:new'},
    });
    await harness.checker.runScheduled();
    expect(harness.deploys).toEqual(['p1']);
    expect(harness.written.p1).toMatchObject({
      result: CheckResult.DEPLOY_QUEUED,
      message: 'p1 queued\npull failed: redis:7',
    });
  });

  it('records the newer images a deploy brings in', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p1', 'cache', {image: 'redis:7'}),
      makeContainer('p2', 'app', {image: 'app:1'}),
    ];
    const harness = createHarness({
      containers,
      records: {p2: queuedRecord(['sha256:new'])},
      latestIds: {'web:1': 'sha256:new'},
    });
    await harness.checker.runScheduled();
    expect(harness.written.p1).toMatchObject({
      result: CheckResult.DEPLOY_QUEUED,
      deployImageIds: ['sha256:new'],
    });
    expect(harness.written.p2).toMatchObject({
      result: CheckResult.UP_TO_DATE,
      deployImageIds: [],
    });
  });

  it('checks a queued deploy without deploying it again', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p2', 'app', {image: 'app:1'}),
    ];
    const queued = queuedRecord(['sha256:new']);
    const harness = createHarness({
      containers,
      records: {p1: queued, p2: queued},
      latestIds: {'web:1': 'sha256:new'},
    });
    expect(await harness.checker.runScheduled()).toBe(2);
    expect(harness.deploys).toEqual([]);
    expect(harness.written.p1).toMatchObject({
      result: CheckResult.OUTDATED,
      message: expect.stringContaining('has not started the newer image'),
    });
    expect(harness.written.p2.result).toBe(CheckResult.UP_TO_DATE);

    const manual = createHarness({
      containers,
      records: {p1: queued},
      latestIds: {'web:1': 'sha256:new'},
    });
    await manual.checker.checkNow('p1').done;
    expect(manual.deploys).toEqual(['p1']);
  });

  it('deploys again when a newer image comes out after a queued deploy', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p1', 'cache', {image: 'redis:7'}),
    ];
    const harness = createHarness({
      containers,
      records: {p1: queuedRecord(['sha256:v2'])},
      latestIds: {'web:1': 'sha256:v3', 'redis:7': 'sha256:v2'},
    });
    await harness.checker.runScheduled();
    expect(harness.deploys).toEqual(['p1']);
    expect(harness.written.p1).toMatchObject({
      result: CheckResult.DEPLOY_QUEUED,
      deployImageIds: ['sha256:v3', 'sha256:v2'],
    });
  });

  it('shows the failed pulls next to a pending deploy', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p1', 'cache', {image: 'redis:7'}),
    ];
    const harness = createHarness({
      containers,
      records: {p1: queuedRecord(['sha256:new'])},
      latestIds: {'web:1': 'sha256:new'},
      failPulls: ['redis:7'],
    });
    await harness.checker.runScheduled();
    expect(harness.written.p1.result).toBe(CheckResult.OUTDATED);
    expect(harness.written.p1.message).toMatch(
      /has not started the newer image[\s\S]*pull failed: redis:7/,
    );
  });

  it('keeps checking an untagged image only when the last check saw it', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p2', 'app', {image: 'app:1'}),
    ];
    const outdated = checkedImageIds => ({
      checkedAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
      result: CheckResult.OUTDATED,
      checkedImageIds,
    });
    const options = {
      containers,
      unknownKeys: ['p1/web', 'p2/app'],
      records: {p1: outdated(['sha256:old-web:1']), p2: outdated([])},
      latestIds: {'web:1': 'sha256:new'},
    };
    const harness = createHarness(options);
    expect(await harness.checker.runScheduled()).toBe(1);
    expect(harness.pulls).toEqual(['web:1']);
    expect(harness.deploys).toEqual(['p1']);
    expect(harness.written.p1.checkedImageIds).toEqual(['sha256:old-web:1']);

    const manual = createHarness(options);
    await manual.checker.checkNow('p1').done;
    await manual.checker.checkNow('p2').done;
    expect(manual.deploys).toEqual(['p1']);
    expect(manual.written.p2.message).toMatch(/No image of this resource/);
    expect(manual.written.p2).not.toHaveProperty('checkedImageIds');
  });

  it('keeps pulls and deploys within their limits', async () => {
    const containers = Array.from({length: 12}, (_, index) =>
      makeContainer(`p${index}`, 'web', {image: `img-${index}:1`}),
    );
    const latestIds = Object.fromEntries(
      containers.map(container => [container.image, 'sha256:new']),
    );
    const harness = createHarness({containers, latestIds, waitMs: 5});
    await harness.checker.runScheduled();
    expect(harness.pulls).toHaveLength(12);
    expect(harness.deploys).toHaveLength(12);
    expect(harness.active.maxPulls).toBeLessThanOrEqual(2);
    expect(harness.active.maxDeploys).toBeLessThanOrEqual(3);
    expect(harness.active.maxDeploys).toBeGreaterThan(1);
  });

  it('checks one resource now and marks it while it runs', async () => {
    const containers = [makeContainer('p1', 'web')];
    const harness = createHarness({containers, resources: {}, waitMs: 5});
    const first = harness.checker.checkNow('p1');
    expect(first.isStarted).toBe(true);
    expect(harness.checker.isChecking('p1')).toBe(true);
    expect(harness.checker.checkNow('p1').isStarted).toBe(false);
    await first.done;
    expect(harness.checker.isChecking('p1')).toBe(false);
    expect(harness.written.p1.result).toBe(CheckResult.UP_TO_DATE);
  });

  it('records an error when the resource to check is gone', async () => {
    const harness = createHarness({containers: []});
    await harness.checker.checkNow('p1').done;
    expect(harness.written.p1).toMatchObject({
      result: CheckResult.ERROR,
      message: 'The resource is not running.',
    });
  });

  it('marks a resource outdated when one replica runs an older image', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1', imageId: 'sha256:new'}),
      makeContainer('p1', 'web', {
        image: 'web:1',
        imageId: 'sha256:old',
        replica: 2,
      }),
      makeContainer('p2', 'app', {image: 'app:1', imageId: 'sha256:new'}),
      makeContainer('p2', 'app', {
        image: 'app:1',
        imageId: 'sha256:new',
        replica: 2,
      }),
    ];
    const harness = createHarness({
      containers,
      latestIds: {'web:1': 'sha256:new', 'app:1': 'sha256:new'},
    });
    expect(await harness.checker.runScheduled()).toBe(2);
    expect(harness.deploys).toEqual(['p1']);
    expect(harness.written.p1.result).toBe(CheckResult.DEPLOY_QUEUED);
    expect(harness.written.p2.result).toBe(CheckResult.UP_TO_DATE);
  });

  it('never checks a pull request preview now', async () => {
    const containers = [makeContainer('p1-pr-4', 'web', {pullRequestId: 4})];
    const harness = createHarness({containers});
    await harness.checker.checkNow('p1-pr-4').done;
    expect(harness.pulls).toEqual([]);
    expect(harness.written['p1-pr-4'].message).toBe(
      'The resource is not running.',
    );
  });

  it('keeps a resource marked until its record is written', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p2', 'app', {image: 'app:1'}),
      makeContainer('p3', 'db', {image: 'db:1'}),
    ];
    const harness = createHarness({
      containers,
      latestIds: {'app:1': 'sha256:new'},
      failPulls: ['db:1'],
      recordWaitMs: 5,
    });
    await harness.checker.runScheduled();
    expect(harness.checkingWhileWritten).toEqual({
      p1: true,
      p2: true,
      p3: true,
    });
    expect(harness.checker.isChecking('p1')).toBe(false);
  });

  it('does not check a resource again while its check-now record is written', async () => {
    const containers = [makeContainer('p1', 'web')];
    const harness = createHarness({containers, recordWaitMs: 30});
    const {done} = harness.checker.checkNow('p1');
    await delay(10);
    expect(harness.pulls).toHaveLength(1);
    expect(await harness.checker.runScheduled()).toBe(0);
    await done;
    expect(harness.pulls).toHaveLength(1);
  });

  it('refuses to check a resource now when nothing in it can be pulled', async () => {
    const containers = [
      makeContainer('p1', 'built'),
      makeContainer('p1', 'db', {image: 'postgres:17'}),
    ];
    const harness = createHarness({
      containers,
      lockedKeys: ['p1/built'],
      resources: {
        p1: {isEnabled: true, interval: '1d', excludedServices: ['db']},
      },
    });
    await harness.checker.checkNow('p1').done;
    expect(harness.pulls).toEqual([]);
    expect(harness.written.p1.result).toBe(CheckResult.ERROR);
  });
});
