import {delay} from 'es-toolkit';
import {describe, expect, it} from 'vitest';
import {
  collectServices,
  createUpdateChecker,
  groupByResource,
  isPreviewContainer,
  selectDueServices,
} from '../../src/features/updates/checker.js';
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

function digestsFor(containers, lockedKeys = []) {
  return new Map(
    containers.map(container => [
      container.imageId,
      lockedKeys.includes(container.key) ? [] : [`${container.image}@sha256:1`],
    ]),
  );
}

function enableAll(containers, interval = '1d') {
  return Object.fromEntries(
    containers.map(container => [container.key, {isEnabled: true, interval}]),
  );
}

function createHarness({
  containers,
  lockedKeys = [],
  services = enableAll(containers),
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
    readRepoDigests: async () => digestsFor(containers, lockedKeys),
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
    readServices: async () => services,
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

describe('selectDueServices', () => {
  const containers = [
    makeContainer('p1', 'web'),
    makeContainer('p1', 'web'),
    makeContainer('p1', 'worker'),
    makeContainer('p2', 'app'),
    makeContainer('p3', 'built'),
    makeContainer('p4', 'off'),
  ];

  it('keeps enabled, due, pullable services once each', () => {
    const services = enableAll(containers);
    services['p4/off'].isEnabled = false;
    const due = selectDueServices({
      containers,
      repoDigests: digestsFor(containers, ['p3/built']),
      services,
      records: {
        'p2/app': {
          checkedAt: new Date(NOW - 1000).toISOString(),
          result: CheckResult.UP_TO_DATE,
        },
      },
      now: NOW,
      checkingKeys: new Set(['p1/worker']),
    });
    expect(due.map(container => container.key)).toEqual(['p1/web']);
  });

  it('leaves out pull request previews', () => {
    const containers = [
      makeContainer('p1', 'web', {pullRequestId: 0}),
      makeContainer('p1-pr-7', 'web', {pullRequestId: 7}),
    ];
    const due = selectDueServices({
      containers,
      repoDigests: digestsFor(containers),
      services: enableAll(containers),
      records: {},
      now: NOW,
    });
    expect(due.map(container => container.key)).toEqual(['p1/web']);
  });
});

describe('collectServices', () => {
  it('keeps one entry per service with every replica image', () => {
    const services = collectServices([
      makeContainer('p1', 'web', {imageId: 'sha256:a'}),
      makeContainer('p1', 'web', {imageId: 'sha256:b', replica: 2}),
      makeContainer('p1', 'web', {imageId: 'sha256:a', replica: 3}),
      makeContainer('p2', 'app', {pullRequestId: 3}),
    ]);
    expect(services).toHaveLength(1);
    expect(services[0]).toMatchObject({
      key: 'p1/web',
      imageIds: ['sha256:a', 'sha256:b'],
    });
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

describe('groupByResource', () => {
  it('groups services by their Coolify resource', () => {
    const groups = groupByResource([
      makeContainer('p1', 'a'),
      makeContainer('p1', 'b'),
      makeContainer('p2', 'c'),
    ]);
    expect(Object.keys(groups)).toEqual(['p1', 'p2']);
    expect(groups.p1).toHaveLength(2);
  });
});

describe('createUpdateChecker', () => {
  it('records up-to-date and outdated services and deploys once per resource', async () => {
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
    expect(count).toBe(4);
    expect(harness.pulls.sort()).toEqual([
      'postgres:17',
      'shared:1',
      'worker:1',
    ]);
    expect(harness.deploys.sort()).toEqual(['p1', 'p2']);
    expect(harness.written['p3/db']).toMatchObject({
      result: CheckResult.UP_TO_DATE,
      checkedAt: new Date(NOW).toISOString(),
    });
    expect(harness.written['p1/web']).toMatchObject({
      result: CheckResult.DEPLOY_QUEUED,
      message: 'p1 queued',
    });
    expect(harness.tokenErrors).toEqual([null]);
    expect(harness.checker.isChecking('p1/web')).toBe(false);
  });

  it('never pulls a locked or disabled service', async () => {
    const containers = [
      makeContainer('p1', 'built'),
      makeContainer('p2', 'off'),
    ];
    const harness = createHarness({
      containers,
      lockedKeys: ['p1/built'],
      services: {'p1/built': {isEnabled: true, interval: '1d'}},
    });
    expect(await harness.checker.runScheduled()).toBe(0);
    expect(harness.pulls).toEqual([]);
    expect(harness.tokenErrors).toEqual([]);
  });

  it('skips the run and records the error when the token is rejected', async () => {
    const containers = [makeContainer('p1', 'web')];
    const harness = createHarness({
      containers,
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

  it('records pull and deploy failures per service', async () => {
    const containers = [
      makeContainer('p1', 'web', {image: 'web:1'}),
      makeContainer('p2', 'app', {image: 'app:1'}),
    ];
    const harness = createHarness({
      containers,
      failPulls: ['web:1'],
      failDeploys: ['p2'],
      latestIds: {'app:1': 'sha256:new'},
    });
    await harness.checker.runScheduled();
    expect(harness.written['p1/web']).toMatchObject({
      result: CheckResult.ERROR,
      message: 'pull failed: web:1',
    });
    expect(harness.written['p2/app'].result).toBe(CheckResult.ERROR);
    expect(harness.written['p2/app'].message).toMatch(
      /deploy failed: HTTP 500/,
    );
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

  it('checks one service now and marks it while it runs', async () => {
    const containers = [makeContainer('p1', 'web')];
    const harness = createHarness({
      containers,
      services: {},
      waitMs: 5,
    });
    const first = harness.checker.checkNow('p1/web');
    expect(first.isStarted).toBe(true);
    expect(harness.checker.isChecking('p1/web')).toBe(true);
    expect(harness.checker.checkNow('p1/web').isStarted).toBe(false);
    await first.done;
    expect(harness.checker.isChecking('p1/web')).toBe(false);
    expect(harness.written['p1/web'].result).toBe(CheckResult.UP_TO_DATE);
  });

  it('records an error when the service to check is gone', async () => {
    const harness = createHarness({containers: []});
    await harness.checker.checkNow('p1/web').done;
    expect(harness.written['p1/web']).toMatchObject({
      result: CheckResult.ERROR,
      message: 'The container is not running.',
    });
  });

  it('marks a service outdated when one replica runs an older image', async () => {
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
    expect(harness.written['p1/web'].result).toBe(CheckResult.DEPLOY_QUEUED);
    expect(harness.written['p2/app'].result).toBe(CheckResult.UP_TO_DATE);
  });

  it('never checks a pull request preview now', async () => {
    const containers = [makeContainer('p1-pr-4', 'web', {pullRequestId: 4})];
    const harness = createHarness({containers});
    await harness.checker.checkNow('p1-pr-4/web').done;
    expect(harness.pulls).toEqual([]);
    expect(harness.written['p1-pr-4/web'].message).toBe(
      'The container is not running.',
    );
  });

  it('keeps a service marked until its record is written', async () => {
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
      'p1/web': true,
      'p2/app': true,
      'p3/db': true,
    });
    expect(harness.checker.isChecking('p1/web')).toBe(false);
  });

  it('does not check a service again while its check-now record is written', async () => {
    const containers = [makeContainer('p1', 'web')];
    const harness = createHarness({containers, recordWaitMs: 30});
    const {done} = harness.checker.checkNow('p1/web');
    await delay(10);
    expect(harness.pulls).toHaveLength(1);
    expect(await harness.checker.runScheduled()).toBe(0);
    await done;
    expect(harness.pulls).toHaveLength(1);
  });

  it('refuses to check a locked service now', async () => {
    const containers = [makeContainer('p1', 'built')];
    const harness = createHarness({containers, lockedKeys: ['p1/built']});
    await harness.checker.checkNow('p1/built').done;
    expect(harness.pulls).toEqual([]);
    expect(harness.written['p1/built'].result).toBe(CheckResult.ERROR);
  });
});
