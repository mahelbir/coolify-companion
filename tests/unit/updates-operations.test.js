import {beforeEach, describe, expect, it} from 'vitest';
import {ImageOrigin} from '../../src/features/updates/images.js';
import {createUpdatesOperations} from '../../src/features/updates/operations.js';
import {buildUpdateRows} from '../../src/features/updates/rows.js';
import {getResourceSettings} from '../../src/features/updates/settings-schema.js';
import {OutcomeStatus} from '../../src/lib/operations.js';

function makeContainer(project, service, projectName = 'Main') {
  return {
    id: `${project}-${service}`,
    key: `${project}/${service}`,
    project,
    service,
    name: `${service}-1`,
    image: `${service}:1`,
    imageId: `sha256:${service}`,
    projectName,
    environmentName: 'production',
    resourceName: project,
  };
}

const containers = [
  makeContainer('shop', 'web'),
  makeContainer('shop', 'db'),
  makeContainer('blog', 'web'),
  makeContainer('tool', 'built'),
  makeContainer('wiki', 'web', 'Docs'),
];

const imageOrigins = new Map([
  ['sha256:web', ImageOrigin.REGISTRY],
  ['sha256:db', ImageOrigin.REGISTRY],
  ['sha256:built', ImageOrigin.LOCAL],
]);

let resources;
let checkingKeys;
let dockerError;
let operations;

async function readLater(source) {
  const copy = structuredClone(source);
  await new Promise(resolve => setImmediate(resolve));
  return copy;
}

async function loadUpdateRows({key = null} = {}) {
  const saved = await readLater(resources);
  if (dockerError !== null) {
    return {rows: [], dockerError};
  }
  return {
    rows: buildUpdateRows({
      containers: containers.filter(
        container => key === null || container.project === key,
      ),
      imageOrigins,
      resources: saved,
      records: {},
      links: new Map(),
      isChecking: rowKey => checkingKeys.includes(rowKey),
    }),
    dockerError: null,
  };
}

beforeEach(() => {
  resources = {};
  checkingKeys = [];
  dockerError = null;
  operations = createUpdatesOperations({
    loadUpdateRows,
    loadTokenStatus: async () => ({hasToken: true, tokenError: null}),
    readUpdateSettings: async key =>
      getResourceSettings(await readLater(resources), key),
    patchUpdateResources: async patches => {
      for (const [key, patch] of Object.entries(patches)) {
        resources[key] = {...resources[key], ...patch};
      }
    },
    startUpdateCheck: key => checkingKeys.push(key),
  });
});

function listKeys({list}) {
  return list.groups.flatMap(group => group.rows.map(row => row.key));
}

describe('updates_list', () => {
  it('lists every running resource when nothing is asked for', async () => {
    const {details} = await operations.list.execute();
    expect(listKeys(details)).toEqual(['wiki', 'blog', 'shop', 'tool']);
    expect(details).toMatchObject({hasToken: true, dockerError: null});
  });

  it('narrows the list by search, filter and page', async () => {
    resources = {shop: {isEnabled: true}, blog: {isEnabled: true}};
    const enabled = await operations.list.execute({filter: 'enabled'});
    expect(listKeys(enabled.details)).toEqual(['blog', 'shop']);
    const searched = await operations.list.execute({q: 'db:1'});
    expect(listKeys(searched.details)).toEqual(['shop']);
    const unknown = await operations.list.execute({filter: 'nope'});
    expect(unknown.status).toBe(OutcomeStatus.INVALID);
  });
});

describe('saving a resource', () => {
  it('turns checks on and off', async () => {
    await operations.resourceEnabledSave.execute({
      key: 'shop',
      isEnabled: true,
    });
    expect(resources).toEqual({shop: {isEnabled: true}});
  });

  it('refuses a resource that cannot be updated and says why', async () => {
    const locked = await operations.resourceEnabledSave.execute({
      key: 'tool',
      isEnabled: true,
    });
    expect(locked).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message:
        'Every image of this resource is built locally and cannot be pulled.',
    });
    const missing = await operations.resourceIntervalSave.execute({
      key: 'gone',
      interval: '6h',
    });
    expect(missing).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message: 'This resource is not running anymore.',
    });
    expect(resources).toEqual({});
  });

  it('changes only the images it names', async () => {
    resources = {shop: {excludedServices: ['gone', 'web']}};
    await operations.resourceImagesSave.execute({
      key: 'shop',
      includedServices: ['web'],
      excludedServices: ['db'],
    });
    expect(resources.shop.excludedServices).toEqual(['gone', 'db']);
    await operations.resourceImagesSave.execute({
      key: 'shop',
      includedServices: ['db'],
    });
    expect(resources.shop.excludedServices).toEqual(['gone']);
  });

  it('leaves out what an older version left out by service', async () => {
    resources = {shop: {excludedServices: [], onlyServices: ['web']}};
    await operations.resourceImagesSave.execute({
      key: 'shop',
      includedServices: ['web'],
    });
    expect(resources.shop).toEqual({
      excludedServices: ['db'],
      onlyServices: null,
    });
  });

  it('refuses a service or an image the resource does not have', async () => {
    const service = await operations.resourceImagesSave.execute({
      key: 'shop',
      excludedServices: ['web', 'webb'],
    });
    expect(service).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message: 'This resource has no service named webb.',
    });
    const image = await operations.tagCheckDismiss.execute({
      key: 'shop',
      image: 'redis:7',
      result: 'newer',
    });
    expect(image).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message: 'This resource does not run redis:7.',
    });
    expect(resources).toEqual({});
  });

  it('tells a Docker outage from a resource that is gone', async () => {
    dockerError = 'Docker is not reachable: connect ENOENT';
    for (const outcome of [
      await operations.resourceEnabledSave.execute({
        key: 'shop',
        isEnabled: true,
      }),
      await operations.groupEnabledSave.execute({
        projectName: 'Main',
        environmentName: 'production',
        isEnabled: true,
      }),
    ]) {
      expect(outcome).toMatchObject({
        status: OutcomeStatus.REFUSED,
        message: dockerError,
      });
    }
    const {details} = await operations.resourceGet.execute({key: 'shop'});
    expect(details).toMatchObject({row: null, dockerError});
  });

  it('saves an interval only when it is a duration', async () => {
    const invalid = await operations.resourceIntervalSave.execute({
      key: 'shop',
      interval: 'soon',
    });
    expect(invalid).toMatchObject({
      status: OutcomeStatus.INVALID,
      message: 'Must be a duration such as 30m, 12h or 1d',
    });
    expect(resources).toEqual({});
    const saved = await operations.resourceIntervalSave.execute({
      key: 'shop',
      interval: '6h',
    });
    expect(saved.message).toBe('Checks every 6h.');
    expect(resources.shop.interval).toBe('6h');
  });

  it('keeps both choices when two callers save at the same time', async () => {
    await Promise.all([
      operations.tagCheckDismiss.execute({
        key: 'shop',
        image: 'web:1',
        result: 'newer',
        tag: '2',
      }),
      operations.tagCheckDismiss.execute({
        key: 'shop',
        image: 'db:1',
        result: 'newer',
        tag: '3',
      }),
    ]);
    expect(resources.shop.dismissedTagChecks).toEqual([
      {image: 'web:1', result: 'newer', tag: '2'},
      {image: 'db:1', result: 'newer', tag: '3'},
    ]);
    await Promise.all([
      operations.resourceImagesSave.execute({
        key: 'shop',
        excludedServices: ['web'],
      }),
      operations.resourceImagesSave.execute({
        key: 'shop',
        excludedServices: ['db'],
      }),
    ]);
    expect(resources.shop.excludedServices).toEqual(['web', 'db']);
  });
});

describe('updates_group_enabled_save', () => {
  it('leaves out other groups and resources built locally', async () => {
    const outcome = await operations.groupEnabledSave.execute({
      projectName: 'Main',
      environmentName: 'production',
      isEnabled: true,
    });
    expect(outcome.message).toBe('Enabled update checks for 2 resources.');
    expect(resources).toEqual({
      shop: {isEnabled: true},
      blog: {isEnabled: true},
    });
  });

  it('changes only what the search and filter show', async () => {
    resources = {shop: {isEnabled: true}, blog: {isEnabled: true}};
    const outcome = await operations.groupEnabledSave.execute({
      projectName: 'Main',
      environmentName: 'production',
      isEnabled: false,
      q: 'shop',
      filter: 'enabled',
    });
    expect(outcome.message).toBe('Disabled update checks for 1 resource.');
    expect(resources.blog.isEnabled).toBe(true);
  });
});

describe('updates_check_start', () => {
  it('starts a check that the resource then shows', async () => {
    const outcome = await operations.checkStart.execute({key: 'shop'});
    expect(outcome.status).toBe(OutcomeStatus.SUCCESS);
    expect(outcome.details.row.isChecking).toBe(true);
    const {details} = await operations.resourceGet.execute({key: 'shop'});
    expect(details.row.isChecking).toBe(true);
    expect(details).toMatchObject({hasToken: true, tokenError: null});
  });

  it('starts nothing for a resource it refuses', async () => {
    for (const key of ['tool', 'gone']) {
      const outcome = await operations.checkStart.execute({key});
      expect(outcome.status).toBe(OutcomeStatus.REFUSED);
    }
    expect(checkingKeys).toEqual([]);
  });
});
