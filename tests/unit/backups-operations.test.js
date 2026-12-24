import {beforeEach, describe, expect, it} from 'vitest';
import {backupsOperations} from '../../src/features/backups/operations.js';
import {backupsDeps} from '../../src/features/backups/runtime.js';
import {OutcomeStatus} from '../../src/lib/operations.js';
import {patchSettings, patchState, settings} from '../../src/lib/settings.js';

const KEY = 'app-uuid';
const DATABASES = [
  {path: '/data/a.db', services: ['web']},
  {path: '/data/b.db', services: ['worker']},
];
const NESTED_READY_PATH = '/data/coolify/backups/ready';

const RESOURCE_SETTINGS = {
  isEnabled: true,
  interval: '6h',
  keepCount: 5,
  keepDays: 7,
  excludedDatabases: ['/data/gone.db'],
  onlyServices: null,
};

async function readResourceSettings() {
  return (await settings.get('backups')).resources[KEY];
}

beforeEach(async () => {
  Object.assign(backupsDeps, {
    listContainers: async () => [
      {
        id: 'web-id',
        name: 'web-1',
        image: 'web:latest',
        project: KEY,
        service: 'web',
        key: `${KEY}/web`,
        projectName: 'main',
        environmentName: 'production',
        resourceName: 'web',
        mounts: [],
      },
    ],
    getResourceLinks: async () => new Map(),
  });
  await patchSettings({
    backups: {
      readyPath: '/data/backup-ready',
      isCoolifyStagingEnabled: false,
      resources: {[KEY]: RESOURCE_SETTINGS},
    },
  });
  await patchState({backups: {resources: {[KEY]: {databases: DATABASES}}}});
});

describe('backups_resource_save', () => {
  it('changes only what it is given', async () => {
    const outcome = await backupsOperations.resourceSave.execute({
      key: KEY,
      keepCount: 9,
    });
    expect(outcome).toMatchObject({
      status: OutcomeStatus.SUCCESS,
      details: {hasEnabledChanged: false},
    });
    expect(await readResourceSettings()).toEqual({
      ...RESOURCE_SETTINGS,
      keepCount: 9,
    });
  });

  it('says when it turned the snapshots on or off', async () => {
    const outcome = await backupsOperations.resourceSave.execute({
      key: KEY,
      isEnabled: false,
    });
    expect(outcome.details.hasEnabledChanged).toBe(true);
  });

  it('keeps both choices when two callers save at the same time', async () => {
    await Promise.all(
      ['/data/a.db', '/data/b.db'].map(databasePath =>
        backupsOperations.resourceSave.execute({
          key: KEY,
          excludedDatabases: [databasePath],
        }),
      ),
    );
    expect((await readResourceSettings()).excludedDatabases).toEqual([
      '/data/gone.db',
      '/data/a.db',
      '/data/b.db',
    ]);
  });

  it('saves the rest and names a database the resource does not have', async () => {
    const outcome = await backupsOperations.resourceSave.execute({
      key: KEY,
      keepDays: 30,
      excludedDatabases: ['/data/a.db', '/data/typo.db'],
    });
    expect(outcome).toMatchObject({
      status: OutcomeStatus.SUCCESS,
      message:
        'Saved without /data/typo.db, which this resource does not have.',
    });
    expect(await readResourceSettings()).toEqual({
      ...RESOURCE_SETTINGS,
      keepDays: 30,
      excludedDatabases: ['/data/gone.db', '/data/a.db'],
    });
  });

  it('leaves out what an older version left out by service', async () => {
    await patchSettings({
      backups: {
        resources: {[KEY]: {excludedDatabases: [], onlyServices: ['web']}},
      },
    });
    await backupsOperations.resourceSave.execute({
      key: KEY,
      includedDatabases: ['/data/a.db'],
    });
    expect(await readResourceSettings()).toMatchObject({
      excludedDatabases: ['/data/b.db'],
      onlyServices: null,
    });
  });

  it('tells a Docker outage from a resource that is gone', async () => {
    const missing = await backupsOperations.resourceSave.execute({key: 'gone'});
    expect(missing).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message: 'This resource is no longer running in Coolify.',
    });
    backupsDeps.listContainers = async () => {
      throw new Error('connect ENOENT /var/run/docker.sock');
    };
    const unreachable = await backupsOperations.resourceSave.execute({
      key: KEY,
      isEnabled: false,
    });
    expect(unreachable).toMatchObject({
      status: OutcomeStatus.REFUSED,
      message: 'Docker is not reachable: connect ENOENT /var/run/docker.sock',
    });
    expect(await readResourceSettings()).toEqual(RESOURCE_SETTINGS);
  });

  it('names the value it cannot save', async () => {
    const outcome = await backupsOperations.resourceSave.execute({
      key: KEY,
      keepCount: -1,
    });
    expect(outcome).toMatchObject({
      status: OutcomeStatus.INVALID,
      message: 'Keep count must be a whole number from 0 to 100000',
    });
    expect(await readResourceSettings()).toEqual(RESOURCE_SETTINGS);
  });
});

describe('backup folders', () => {
  it('stay apart when both settings change at the same time', async () => {
    const outcomes = await Promise.all([
      backupsOperations.readyPathSave.execute({readyPath: NESTED_READY_PATH}),
      backupsOperations.sourceSave.execute({
        setting: 'isCoolifyStagingEnabled',
        isEnabled: true,
      }),
    ]);
    expect(outcomes.map(outcome => outcome.status)).toEqual([
      OutcomeStatus.SUCCESS,
      OutcomeStatus.INVALID,
    ]);
    expect(await settings.get('backups')).toMatchObject({
      readyPath: NESTED_READY_PATH,
      isCoolifyStagingEnabled: false,
    });
  });
});
