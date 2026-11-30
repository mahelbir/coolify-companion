import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {merge} from 'es-toolkit';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {HOLD_MS} from '../../src/features/backups/hold.js';
import {createMountTable} from '../../src/features/backups/mount-table.js';
import {createBackupsRunner} from '../../src/features/backups/runner.js';
import {backupsSettingsSchema} from '../../src/features/backups/settings-schema.js';
import {backupsStateSchema} from '../../src/features/backups/state-schema.js';

const NOW_MS = 1_700_000_000_000;
const READY = '/data/backup-ready';
const WORK = '/data/.backup-ready-work';
const RESOURCE = 'app-uuid';
const WEB = `${RESOURCE}/web`;
const ENABLED = {resources: {[RESOURCE]: {isEnabled: true}}};

let root;
let clock;
let store;

function local(hostPath) {
  return path.join(root, hostPath);
}

function createSqliteFile(hostPath) {
  const localPath = local(hostPath);
  mkdirSync(path.dirname(localPath), {recursive: true});
  const database = new DatabaseSync(localPath);
  database.exec('create table items (id integer primary key)');
  database.exec('insert into items default values');
  database.close();
}

function container(key, sources) {
  const [project, service] = key.split('/');
  return {
    key,
    project,
    service,
    name: `${service}-1`,
    mounts: sources.map(Source => ({Type: 'bind', Source})),
  };
}

function createRunner({settings = {}, containers = [], ...overrides} = {}) {
  const config = backupsSettingsSchema.parse(settings);
  return createBackupsRunner({
    fsRoot: root,
    now: () => clock,
    readSettings: async () => config,
    writeResourceSettings: async (key, patch) => {
      config.resources[key] = {...config.resources[key], ...patch};
    },
    readState: async () => store,
    patchState: async patch => {
      store = backupsStateSchema.parse(merge(structuredClone(store), patch));
    },
    listContainers: async () => containers,
    listOpenFiles: async () => new Set(),
    readMountTable: async () => createMountTable(new Map()),
    ...overrides,
  });
}

function snapshotNames(databasePath) {
  const dir = local(`${READY}/sqlite${databasePath}`);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function foundPaths(key) {
  return store.resources[key].databases.map(database => database.path);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'backups-run-'));
  clock = NOW_MS;
  store = backupsStateSchema.parse(undefined);
});

afterEach(() => {
  rmSync(root, {recursive: true, force: true});
});

describe('backups run', () => {
  it('records the run and holds deletions on the first run', async () => {
    const result = await createRunner().run();
    expect(result.hasGap).toBe(true);
    expect(store.lastRunAt).toBe(NOW_MS);
    expect(store.holdUntil).toBe(NOW_MS + HOLD_MS);
    expect(store.lastRun).toMatchObject({startedAt: NOW_MS, errors: []});
  });

  it('touches no folder while nothing is turned on', async () => {
    const result = await createRunner().run();
    expect(result.errors).toEqual([]);
    expect(existsSync(local(WORK))).toBe(false);
    expect(existsSync(local(READY))).toBe(false);
    expect(store.lastFinishedAt).toBe(NOW_MS);
  });

  it('prepares and empties a tagged work folder', async () => {
    mkdirSync(local(`${WORK}/leftover`), {recursive: true});
    writeFileSync(local(`${WORK}/CACHEDIR.TAG`), 'old');
    writeFileSync(local(`${WORK}/leftover/file`), 'x');
    await createRunner({settings: ENABLED}).run();
    expect(readdirSync(local(WORK))).toEqual(['CACHEDIR.TAG']);
    expect(readFileSync(local(`${WORK}/CACHEDIR.TAG`), 'utf8')).toContain(
      'Signature: 8a477f597d28d172789f06886806bc55',
    );
  });

  it('refuses a work folder it did not create', async () => {
    mkdirSync(local(WORK), {recursive: true});
    writeFileSync(local(`${WORK}/precious`), 'x');
    const result = await createRunner({settings: ENABLED}).run();
    expect(result.errors[0]).toContain('Work folder not ready');
    expect(existsSync(local(`${WORK}/precious`))).toBe(true);
  });

  it('skips Coolify staging when it is off', async () => {
    const result = await createRunner().run();
    expect(result.errors).toEqual([]);
    expect(existsSync(local('/data/coolify/backups/CACHEDIR.TAG'))).toBe(false);
  });

  it('stops Coolify staging when the open file check fails', async () => {
    const source = local('/data/coolify/backups/app/dump.gz');
    mkdirSync(path.dirname(source), {recursive: true});
    writeFileSync(source, 'x');
    clock = Date.now() + 60 * 60 * 1000;
    const result = await createRunner({
      settings: {isCoolifyStagingEnabled: true},
      listOpenFiles: async () => new Set(),
    }).run();
    expect(result.errors).toEqual([
      expect.stringContaining('cannot see a file this panel holds open'),
    ]);
    expect(store.lastRun.errors).toEqual(result.errors);
    expect(existsSync(local(`${READY}/coolify/app/dump.gz`))).toBe(false);
  });

  it('snapshots enabled resources when due and applies retention after the hold', async () => {
    createSqliteFile('/data/app/app.db');
    const runner = createRunner({
      settings: {
        resources: {
          [RESOURCE]: {isEnabled: true, interval: '1h', keepCount: 2},
        },
      },
      containers: [container(WEB, ['/data/app'])],
    });
    await runner.run();
    expect(snapshotNames('/data/app/app.db')).toEqual(['1700000000-app.db']);
    expect(store.resources[RESOURCE]).toMatchObject({
      databases: [{path: '/data/app/app.db', services: ['web']}],
      lastSnapshot: {status: 'success'},
    });

    clock += 60 * 1000;
    await runner.run();
    expect(snapshotNames('/data/app/app.db')).toHaveLength(1);

    for (let step = 1; step <= 3; step += 1) {
      clock += 60 * 60 * 1000 - 5000;
      store.lastRunAt = clock - 60 * 1000;
      await runner.run();
    }
    expect(snapshotNames('/data/app/app.db')).toHaveLength(4);

    store.holdUntil = null;
    clock += 60 * 1000;
    store.lastRunAt = clock - 60 * 1000;
    await runner.run();
    expect(snapshotNames('/data/app/app.db')).toHaveLength(2);
  });

  it('snapshots each database of a resource once and skips the excluded ones', async () => {
    createSqliteFile('/data/app/app.db');
    createSqliteFile('/data/cache/cache.db');
    await createRunner({
      settings: {
        resources: {
          [RESOURCE]: {
            isEnabled: true,
            excludedDatabases: ['/data/cache/cache.db'],
          },
        },
      },
      containers: [
        container(WEB, ['/data/app']),
        container(`${RESOURCE}/worker`, ['/data/app', '/data/cache']),
      ],
    }).run();
    expect(store.resources[RESOURCE].databases).toEqual([
      {path: '/data/app/app.db', services: ['web', 'worker']},
      {path: '/data/cache/cache.db', services: ['worker']},
    ]);
    expect(snapshotNames('/data/app/app.db')).toHaveLength(1);
    expect(snapshotNames('/data/cache/cache.db')).toEqual([]);
    expect(store.resources[RESOURCE].lastSnapshot).toMatchObject({
      status: 'success',
      message: '1 snapshot taken',
    });
  });

  it('keeps moved choices to the databases of the services that were on', async () => {
    createSqliteFile('/data/app/app.db');
    createSqliteFile('/data/worker/worker.db');
    const settings = {
      services: {
        [WEB]: {isEnabled: true},
        [`${RESOURCE}/worker`]: {isEnabled: false},
      },
    };
    let config;
    const runner = createRunner({
      settings,
      containers: [
        container(WEB, ['/data/app']),
        container(`${RESOURCE}/worker`, ['/data/worker']),
      ],
      readSettings: async () => {
        config ??= backupsSettingsSchema.parse(settings);
        return config;
      },
      writeResourceSettings: async (key, patch) => {
        config.resources[key] = {...config.resources[key], ...patch};
      },
    });
    await runner.run();
    expect(snapshotNames('/data/app/app.db')).toHaveLength(1);
    expect(snapshotNames('/data/worker/worker.db')).toEqual([]);
    expect(config.resources[RESOURCE]).toMatchObject({
      excludedDatabases: ['/data/worker/worker.db'],
      onlyServices: null,
    });
  });

  it('keeps a moved allow-list until a scan finds databases', async () => {
    const settings = {
      services: {
        [WEB]: {isEnabled: true},
        [`${RESOURCE}/worker`]: {isEnabled: false},
      },
    };
    const config = backupsSettingsSchema.parse(settings);
    const runner = createRunner({
      settings,
      containers: [
        container(WEB, ['/data/app']),
        container(`${RESOURCE}/worker`, ['/data/worker']),
      ],
      readSettings: async () => config,
      writeResourceSettings: async (key, patch) => {
        config.resources[key] = {...config.resources[key], ...patch};
      },
    });
    await runner.run();
    expect(config.resources[RESOURCE].onlyServices).toEqual(['web']);
  });

  it('leaves a choice saved during the scan alone', async () => {
    createSqliteFile('/data/app/app.db');
    createSqliteFile('/data/worker/worker.db');
    const settings = {
      services: {
        [WEB]: {isEnabled: true},
        [`${RESOURCE}/worker`]: {isEnabled: false},
      },
    };
    const stale = backupsSettingsSchema.parse(settings);
    const current = structuredClone(stale);
    current.resources[RESOURCE].onlyServices = null;
    const writes = [];
    let reads = 0;
    const runner = createRunner({
      settings,
      containers: [
        container(WEB, ['/data/app']),
        container(`${RESOURCE}/worker`, ['/data/worker']),
      ],
      readSettings: async () => (reads++ === 0 ? stale : current),
      writeResourceSettings: async (key, patch) => {
        writes.push(patch);
      },
    });
    await runner.run();
    expect(writes).toEqual([]);
    expect(snapshotNames('/data/worker/worker.db')).toHaveLength(1);
  });

  it('ignores disabled resources and snapshots a shared database once', async () => {
    createSqliteFile('/data/shared/app.db');
    await createRunner({
      settings: {
        resources: {
          [RESOURCE]: {isEnabled: true},
          other: {isEnabled: true},
          off: {isEnabled: false},
        },
      },
      containers: [
        container(WEB, ['/data/shared']),
        container('other/worker', ['/data/shared']),
        container('off/disabled', ['/data/off']),
      ],
    }).run();
    expect(snapshotNames('/data/shared/app.db')).toHaveLength(1);
    expect(store.resources.off).toBeUndefined();
  });

  it('records an error when an enabled resource has no database or container', async () => {
    const result = await createRunner({
      settings: {
        resources: {[RESOURCE]: {isEnabled: true}, gone: {isEnabled: true}},
      },
      containers: [container(WEB, ['/data/empty'])],
    }).run();
    expect(result.errors).toEqual([
      `${RESOURCE}: No SQLite database was found in its mounts`,
      'gone: No container of this resource was found',
    ]);
    expect(store.resources[RESOURCE].lastSnapshot.status).toBe('error');
  });

  it('records an error when Docker is unreachable', async () => {
    const result = await createRunner({
      settings: ENABLED,
      listContainers: async () => {
        throw new Error('connect ENOENT /var/run/docker.sock');
      },
    }).run();
    expect(result.errors[0]).toContain('SQLite snapshots skipped');
    expect(store.resources[RESOURCE].lastSnapshot.status).toBe('error');
  });

  it('forces a snapshot for one resource on demand', async () => {
    createSqliteFile('/data/app/app.db');
    const runner = createRunner({
      containers: [container(WEB, ['/data/app'])],
    });
    await runner.run({resourceKey: RESOURCE, isForced: true});
    clock += 2000;
    await runner.run({resourceKey: RESOURCE, isForced: true});
    expect(snapshotNames('/data/app/app.db')).toEqual([
      '1700000000-app.db',
      '1700000002-app.db',
    ]);
    expect(store.lastRun).toBeNull();
  });

  it('measures the run gap from the end of the previous run', async () => {
    store.lastRunAt = clock - 20 * 60 * 1000;
    store.lastFinishedAt = clock - 60 * 1000;
    store.holdUntil = null;
    const runner = createRunner({
      now: () => {
        const value = clock;
        clock += 5 * 60 * 1000;
        return value;
      },
    });
    const result = await runner.run();
    expect(result.hasGap).toBe(false);
    expect(store.holdUntil).toBeNull();
    expect(store.lastFinishedAt).toBe(NOW_MS + 5 * 60 * 1000);
    expect((await runner.run()).hasGap).toBe(false);
  });

  it('rediscovers databases only when a snapshot may be due', async () => {
    createSqliteFile('/data/app/app.db');
    const runner = createRunner({
      settings: {
        resources: {
          [RESOURCE]: {isEnabled: true, interval: '1h', keepCount: 1},
        },
      },
      containers: [container(WEB, ['/data/app'])],
    });
    await runner.run();
    expect(store.resources[RESOURCE].scannedAt).toBe(NOW_MS);
    createSqliteFile('/data/app/new.db');

    clock += 60 * 1000;
    await runner.run();
    expect(store.resources[RESOURCE].scannedAt).toBe(NOW_MS);
    expect(foundPaths(RESOURCE)).toEqual(['/data/app/app.db']);

    clock += 1000;
    await runner.run({resourceKey: RESOURCE, isForced: true});
    expect(store.resources[RESOURCE].scannedAt).toBe(clock);
    expect(foundPaths(RESOURCE)).toEqual([
      '/data/app/app.db',
      '/data/app/new.db',
    ]);

    clock += 60 * 60 * 1000;
    store.lastFinishedAt = clock - 60 * 1000;
    await runner.run();
    expect(store.resources[RESOURCE].scannedAt).toBe(clock);
    expect(snapshotNames('/data/app/new.db')).toHaveLength(2);
  });

  it('rescans a resource with nothing to snapshot once per interval', async () => {
    createSqliteFile('/data/app/app.db');
    const runner = createRunner({
      settings: {
        resources: {
          [RESOURCE]: {
            isEnabled: true,
            interval: '1h',
            excludedDatabases: ['/data/app/app.db'],
          },
          empty: {isEnabled: true, interval: '1h'},
        },
      },
      containers: [
        container(WEB, ['/data/app']),
        container('empty/web', ['/data/none']),
      ],
    });
    await runner.run();
    expect(store.resources[RESOURCE].scannedAt).toBe(NOW_MS);
    expect(store.resources.empty.scannedAt).toBe(NOW_MS);

    clock += 5 * 60 * 1000;
    store.lastFinishedAt = clock - 60 * 1000;
    await runner.run();
    expect(store.resources[RESOURCE].scannedAt).toBe(NOW_MS);
    expect(store.resources.empty.scannedAt).toBe(NOW_MS);

    clock += 60 * 60 * 1000;
    store.lastFinishedAt = clock - 60 * 1000;
    await runner.run();
    expect(store.resources[RESOURCE].scannedAt).toBe(clock);
    expect(store.resources.empty.scannedAt).toBe(clock);
    expect(snapshotNames('/data/app/app.db')).toEqual([]);
  });

  it('leaves a sqlite folder with foreign files alone', async () => {
    createSqliteFile('/data/app/app.db');
    mkdirSync(local(`${READY}/sqlite/data/app/app.db`), {recursive: true});
    writeFileSync(local(`${READY}/sqlite/data/app/app.db/1-app.db`), 'x');
    const result = await createRunner({
      settings: {resources: {[RESOURCE]: {isEnabled: true, keepCount: 1}}},
      containers: [container(WEB, ['/data/app'])],
    }).run();
    expect(result.errors).toEqual([
      expect.stringContaining('holds files this panel did not write'),
    ]);
    expect(store.resources[RESOURCE].lastSnapshot.status).toBe('error');
    expect(snapshotNames('/data/app/app.db')).toEqual(['1-app.db']);
    expect(existsSync(local(`${READY}/sqlite/.coolify-companion`))).toBe(false);
  });

  it('marks the sqlite folder it creates', async () => {
    createSqliteFile('/data/app/app.db');
    await createRunner({
      settings: ENABLED,
      containers: [container(WEB, ['/data/app'])],
    }).run();
    expect(existsSync(local(`${READY}/sqlite/.coolify-companion`))).toBe(true);
  });

  it.each(['/', '/data', '/data/coolify'])(
    'refuses %s as the stored ready folder',
    async readyPath => {
      const result = await createRunner({
        settings: {...ENABLED, readyPath},
        containers: [container(WEB, ['/data/app'])],
      }).run();
      expect(result.errors).toEqual([
        expect.stringContaining('Ready folder refused'),
      ]);
      expect(store.resources[RESOURCE].lastSnapshot.status).toBe('error');
      expect(readdirSync(root)).toEqual([]);
    },
  );

  it('refuses a ready folder that reaches Coolify data through a symlink', async () => {
    mkdirSync(local('/data/coolify'), {recursive: true});
    symlinkSync(local('/data'), local('/ready'));
    const result = await createRunner({
      settings: {...ENABLED, readyPath: '/ready'},
    }).run();
    expect(result.errors).toEqual([
      expect.stringContaining('once symlinks are followed'),
    ]);
  });

  it('follows host symlinks for the ready folder and mounts', async () => {
    mkdirSync(local('/mnt/volume/data'), {recursive: true});
    symlinkSync(local('/mnt/volume/data'), local('/data'));
    createSqliteFile('/data/app/app.db');
    await createRunner({
      settings: ENABLED,
      containers: [container(WEB, ['/data/app'])],
    }).run();
    expect(store.resources[RESOURCE].databases).toEqual([
      {path: '/mnt/volume/data/app/app.db', services: ['web']},
    ]);
    expect(
      readdirSync(
        local(
          '/mnt/volume/data/backup-ready/sqlite/mnt/volume/data/app/app.db',
        ),
      ),
    ).toEqual(['1700000000-app.db']);
    expect(existsSync(local('/mnt/volume/data/.backup-ready-work'))).toBe(true);
  });

  it('refuses a ready folder that leaves the host root', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'backups-outside-'));
    try {
      symlinkSync(outside, local('/data'));
      const result = await createRunner({settings: ENABLED}).run();
      expect(result.errors).toEqual([
        expect.stringContaining('leads outside the host root'),
      ]);
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, {recursive: true, force: true});
    }
  });

  it('records a run that takes too long as an error', async () => {
    createSqliteFile('/data/app/app.db');
    const result = await createRunner({
      settings: ENABLED,
      containers: [container(WEB, ['/data/app'])],
      runTimeoutMs: 50,
      copyDatabase: ({signal}) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    }).run();
    expect(result.errors).toEqual([
      expect.stringContaining('The run took longer than 50 ms and was stopped'),
    ]);
    expect(store.resources[RESOURCE].lastSnapshot.status).toBe('error');
    expect(store.lastFinishedAt).not.toBeNull();
    expect(snapshotNames('/data/app/app.db')).toEqual([]);
  });

  it('scans every resource and saves what it found', async () => {
    createSqliteFile('/data/app/app.db');
    await createRunner({
      containers: [
        container(WEB, ['/data/app']),
        container('other/web', ['/data/none']),
      ],
    }).scan();
    expect(store.resources[RESOURCE]).toMatchObject({
      databases: [{path: '/data/app/app.db', services: ['web']}],
      scannedAt: NOW_MS,
    });
    expect(store.resources.other.databases).toEqual([]);
  });

  it('leaves the Coolify folders of other resources to them', async () => {
    createSqliteFile('/data/coolify/applications/app-uuid/app.db');
    createSqliteFile('/data/coolify/services/other/other.db');
    createSqliteFile('/data/coolify/databases/gone-uuid/gone.db');
    await createRunner({
      containers: [
        container(WEB, ['/data/coolify/applications/app-uuid']),
        container('other/web', ['/data/coolify/services/other']),
        container('coolify-tool/app', ['/data/coolify']),
      ],
    }).scan();
    expect(foundPaths(RESOURCE)).toEqual([
      '/data/coolify/applications/app-uuid/app.db',
    ]);
    expect(foundPaths('other')).toEqual([
      '/data/coolify/services/other/other.db',
    ]);
    expect(foundPaths('coolify-tool')).toEqual([
      '/data/coolify/databases/gone-uuid/gone.db',
    ]);
  });

  it('never enters the Coolify data folder from a wider mount', async () => {
    createSqliteFile('/data/coolify/sentinel/metrics.sqlite');
    createSqliteFile('/data/coolify/applications/app-uuid/app.db');
    createSqliteFile('/data/tool/tool.db');
    await createRunner({
      containers: [
        container(WEB, ['/data/coolify/applications/app-uuid']),
        container('backup-tool/app', ['/data']),
      ],
    }).scan();
    expect(foundPaths('backup-tool')).toEqual(['/data/tool/tool.db']);
    expect(foundPaths(RESOURCE)).toEqual([
      '/data/coolify/applications/app-uuid/app.db',
    ]);
  });

  it('looks inside named volumes only when volume scans are on', async () => {
    createSqliteFile('/var/lib/docker/volumes/app/_data/app.db');
    const volumeContainer = {
      ...container(WEB, []),
      mounts: [{Type: 'volume', Source: '/var/lib/docker/volumes/app/_data'}],
    };
    await createRunner({containers: [volumeContainer]}).scan();
    expect(foundPaths(RESOURCE)).toEqual([]);

    await createRunner({
      settings: {isVolumeScanEnabled: true},
      containers: [volumeContainer],
    }).scan();
    expect(foundPaths(RESOURCE)).toEqual([
      '/var/lib/docker/volumes/app/_data/app.db',
    ]);
  });

  it('scans only the asked resource and keeps the others', async () => {
    createSqliteFile('/data/app/app.db');
    const runner = createRunner({
      containers: [
        container(WEB, ['/data/app']),
        container('other/web', ['/data/none', '/data/gone']),
      ],
      resolveHostPath: async hostPath => {
        if (hostPath === '/data/gone') {
          throw new Error('Too many levels of symbolic links');
        }
        return hostPath;
      },
    });
    await runner.scan({resourceKey: 'other'});
    expect(store.resources[RESOURCE]).toBeUndefined();
    expect(store.resources.other).toMatchObject({
      databases: [],
      scannedAt: NOW_MS,
    });
    expect(store.resources.other.scanError).toContain('/data/gone');

    expect(await runner.scan({resourceKey: 'ghost'})).toEqual({
      errors: ['ghost: The resource is not running.'],
    });
    expect(store.resources.ghost.scanError).toBe(
      'The resource is not running.',
    );
  });
});
