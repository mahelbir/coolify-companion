import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {cookieNames} from '../setup/cookie-names.js';
import {OWNER_MARKER} from '../../src/features/backups/layout.js';
import {createMountTable} from '../../src/features/backups/mount-table.js';
import {backupsDeps} from '../../src/features/backups/runtime.js';
import {isScanning, startScan} from '../../src/features/backups/service.js';
import {backupsTask} from '../../src/features/backups/task.js';
import {INTERVAL_EXAMPLES} from '../../src/lib/settings-fields.js';
import {patchSettings, settings, state} from '../../src/lib/settings.js';
import {buildApp} from '../../src/build.js';

const RESOURCE = 'app-uuid';
const KEY = `${RESOURCE}/web`;
const FORM = {'content-type': 'application/x-www-form-urlencoded'};

let app;
let root;
let csrf;
let containers;

function makeContainer(key, sources, overrides = {}) {
  const [project, service] = key.split('/');
  return {
    id: `${service}-id`,
    name: `${service}-1`,
    image: `${service}:latest`,
    project,
    service,
    key,
    projectName: 'main',
    environmentName: 'production',
    resourceName: service,
    mounts: sources.map(Source => ({Type: 'bind', Source})),
    ...overrides,
  };
}

async function readCsrf() {
  const page = await app.inject({url: '/settings'});
  return {
    token: /"x-csrf-token": "([^"]+)"/.exec(page.body)[1],
    cookie: page.cookies.find(item => item.name === cookieNames.csrf).value,
  };
}

async function startHeldRun() {
  await patchSettings({
    backups: {resources: {[RESOURCE]: {isEnabled: true}}},
  });
  const original = backupsDeps.listContainers;
  let release;
  let hasStarted;
  const started = new Promise(resolve => {
    hasStarted = resolve;
  });
  backupsDeps.listContainers = () => {
    backupsDeps.listContainers = original;
    return new Promise(resolve => {
      hasStarted();
      release = () => resolve(containers);
    });
  };
  const run = backupsTask.trigger();
  await started;
  return async () => {
    backupsDeps.listContainers = original;
    release();
    await run;
  };
}

function post(url, payload = '') {
  return app.inject({
    method: 'POST',
    url,
    payload,
    headers: {...FORM, 'x-csrf-token': csrf.token, 'hx-request': 'true'},
    cookies: {[cookieNames.csrf]: csrf.cookie},
  });
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'backups-route-'));
  const databasePath = path.join(root, 'data/app/app.db');
  mkdirSync(path.dirname(databasePath), {recursive: true});
  const database = new DatabaseSync(databasePath);
  database.exec('create table items (id integer primary key)');
  database.close();
  Object.assign(backupsDeps, {
    fsRoot: root,
    listContainers: async () => containers,
    readMountTable: async () => createMountTable(new Map()),
    listOpenFiles: async () => new Set(),
    getResourceLinks: async () =>
      new Map([['app-uuid', 'https://coolify.example.com/project/p']]),
    getResourceUuids: async () => new Set(),
  });
  app = buildApp({logger: false});
  await app.ready();
  csrf = await readCsrf();
});

beforeEach(() => {
  containers = [
    makeContainer(KEY, ['/data/app']),
    makeContainer('other-uuid/worker', ['/data/none']),
  ];
});

afterAll(async () => {
  await app.close();
  rmSync(root, {recursive: true, force: true});
});

describe('backups page', () => {
  it('opens on every resource and says when no SQLite database is found', async () => {
    const response = await app.inject({url: '/backups'});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('aria-pressed="true">\n    All');
    const sqlite = await app.inject({url: '/backups?filter=sqlite'});
    expect(sqlite.body).toContain('No SQLite databases yet');
  });

  it('lists resources with their Coolify link', async () => {
    const response = await app.inject({url: '/backups?filter=all'});
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Ready folder');
    expect(response.body).toContain(
      'href="https://coolify.example.com/project/p"',
    );
    expect(response.body).toContain('worker');
    expect(response.body).toContain('0/2 enabled');
    expect(response.body).toContain(
      `title="A duration such as ${INTERVAL_EXAMPLES}"`,
    );
  });

  it('renders only the list block for an htmx list request', async () => {
    const response = await app.inject({
      url: '/backups?filter=enabled',
      headers: {'hx-request': 'true', 'hx-target': 'div#resource-list'},
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('<html');
    expect(response.body).toContain('id="resource-list"');
    expect(response.body).toContain('No resources');
  });

  it('shows a callout when Docker is unreachable', async () => {
    const original = backupsDeps.listContainers;
    backupsDeps.listContainers = async () => {
      throw new Error('connect ENOENT /var/run/docker.sock');
    };
    try {
      const response = await app.inject({url: '/backups'});
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('Docker is unreachable');
    } finally {
      backupsDeps.listContainers = original;
    }
  });
});

describe('backups settings', () => {
  it('saves the ready folder and answers with the overview', async () => {
    const response = await post(
      '/backups/settings/ready-path',
      'readyPath=/srv/ready/',
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['hx-trigger']).toContain('Ready folder saved.');
    expect(response.body).toContain('id="backups-overview"');
    expect(await settings.get('backups')).toMatchObject({
      readyPath: '/srv/ready',
    });
  });

  it.each([
    ['ready', 'Must be an absolute path'],
    ['/', 'cannot be the root folder'],
    ['/data', 'data folder'],
    ['/data/coolify', 'data folder'],
    ['/data/coolify/', 'data folder'],
  ])('refuses %s as the ready folder', async (readyPath, message) => {
    const response = await post(
      '/backups/settings/ready-path',
      `readyPath=${encodeURIComponent(readyPath)}`,
    );
    expect(response.statusCode).toBe(400);
    expect(response.headers['hx-trigger']).toContain(message);
  });

  it('saves each source on its own', async () => {
    const on = await post(
      '/backups/settings/sources',
      'setting=isVolumeScanEnabled&isEnabled=true',
    );
    expect(on.statusCode).toBe(204);
    expect(on.headers['hx-trigger']).toContain('Backup settings saved.');
    expect(await settings.get('backups')).toMatchObject({
      isVolumeScanEnabled: true,
    });
    const off = await post(
      '/backups/settings/sources',
      'setting=isVolumeScanEnabled',
    );
    expect(off.statusCode).toBe(204);
    expect(await settings.get('backups')).toMatchObject({
      isVolumeScanEnabled: false,
    });
    const other = await post(
      '/backups/settings/sources',
      'setting=readyPath&isEnabled=true',
    );
    expect(other.statusCode).toBe(400);
  });

  it('keeps the ready folder and the Coolify backups folder apart', async () => {
    await post('/backups/settings/sources', 'setting=isCoolifyStagingEnabled');
    const inside = await post(
      '/backups/settings/ready-path',
      'readyPath=/data/coolify/backups/ready',
    );
    expect(inside.statusCode).toBe(200);
    const staging = await post(
      '/backups/settings/sources',
      'setting=isCoolifyStagingEnabled&isEnabled=true',
    );
    expect(staging.statusCode).toBe(400);
    expect(staging.headers['hx-trigger']).toContain('must not contain');
    expect(staging.headers['hx-trigger']).toContain('backups-overview-refresh');
    expect(await settings.get('backups')).toMatchObject({
      isCoolifyStagingEnabled: false,
    });
    await post('/backups/settings/ready-path', 'readyPath=/data/backup-ready');
    await post(
      '/backups/settings/sources',
      'setting=isCoolifyStagingEnabled&isEnabled=true',
    );
    const nested = await post(
      '/backups/settings/ready-path',
      'readyPath=/data/coolify/backups/ready',
    );
    expect(nested.statusCode).toBe(400);
    expect(nested.headers['hx-trigger']).toContain('must not contain');
  });

  it('shows the fixed Coolify backups folder and no field for it', async () => {
    const page = await app.inject({url: '/backups'});
    expect(page.body).toContain('Stage Coolify backups');
    expect(page.body).toContain(
      'From <span class="font-mono">/data/coolify/backups</span>',
    );
    expect(page.body).toContain(
      '/data/coolify/backups gets a CACHEDIR.TAG so backup tools skip the originals.',
    );
    expect(page.body).not.toContain('name="coolifyBackupsPath"');
    const overview = await app.inject({url: '/backups/overview'});
    expect(overview.statusCode).toBe(200);
    expect(overview.body.trimStart()).toMatch(/^<div id="backups-overview"/);
  });

  it('explains the staging wait and the deletion hold with their lengths', async () => {
    const page = await app.inject({url: '/backups'});
    expect(page.body).toContain('has not changed for 30 minutes');
    expect(page.body).toContain(
      'A safety step after the first start and after unusual events: if backup runs stop for over 10 minutes',
    );
    expect(page.body).toContain(
      'must skip folders with a CACHEDIR.TAG file, such as the hidden work folder',
    );
    expect(page.body).toContain(
      'deletes no staged backup and no old snapshot for 6 hours',
    );
    expect(page.body).not.toMatch(/\bcop(y|ied|ies)\b/i);
    expect(page.body).not.toContain('slow scans down');
  });

  it('saves a resource row', async () => {
    const response = await post(
      '/backups/resources',
      `key=${RESOURCE}&isEnabled=true&interval=30m&keepCount=5&keepDays=7`,
    );
    expect(response.statusCode).toBe(204);
    expect(response.headers['hx-trigger']).toContain('Saved.');
    expect(response.headers['hx-trigger']).toContain('backups-refresh');
    expect((await settings.get('backups')).resources[RESOURCE]).toEqual({
      isEnabled: true,
      interval: '30m',
      keepCount: 5,
      keepDays: 7,
      excludedDatabases: [],
      onlyServices: null,
    });
    const unchanged = await post(
      '/backups/resources',
      `key=${RESOURCE}&isEnabled=true&interval=1h&keepCount=5&keepDays=7`,
    );
    expect(unchanged.headers['hx-trigger']).not.toContain('backups-refresh');
    const invalid = await post(
      '/backups/resources',
      `key=${RESOURCE}&interval=soon&keepCount=1&keepDays=0`,
    );
    expect(invalid.statusCode).toBe(400);
  });

  it('refuses settings for a resource that is not running', async () => {
    const response = await post(
      '/backups/resources',
      'key=ghost-uuid&isEnabled=true&interval=30m&keepCount=5&keepDays=7',
    );
    expect(response.statusCode).toBe(204);
    expect(response.headers['hx-trigger']).toContain('no longer running');
    expect(response.headers['hx-trigger']).toContain('backups-refresh');
    expect((await settings.get('backups')).resources['ghost-uuid']).toBe(
      undefined,
    );
  });
});

describe('backups actions', () => {
  it('scans in the background and refreshes the list when done', async () => {
    const response = await post('/backups/scan');
    expect(response.statusCode).toBe(200);
    expect(response.headers['hx-trigger']).toContain('Scan started.');
    await startScan();
    const quick = await post('/backups/scan');
    expect(JSON.parse(quick.headers['hx-trigger'])).toMatchObject({
      toast: {type: 'success'},
    });
    await startScan();
    expect(isScanning()).toBe(false);
    const status = await app.inject({url: '/backups/scan'});
    expect(JSON.parse(status.headers['hx-trigger'])).toEqual({
      'backups-refresh': true,
    });
    const page = await app.inject({url: '/backups?filter=sqlite'});
    expect(page.body).toContain('/data/app/app.db');
  });

  it('takes a snapshot on demand and reports it on the row', async () => {
    const response = await post(
      '/backups/resources/snapshot',
      `key=${RESOURCE}`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['hx-trigger']).toContain('Snapshot started.');
    await backupsTask.trigger();
    const status = await app.inject({
      url: `/backups/resources/status?key=${RESOURCE}`,
    });
    expect(status.statusCode).toBe(200);
    expect(status.body).toContain('Done');
    expect(status.body).not.toContain('hx-trigger="every 2s"');
  });

  it('scans one resource on demand and shows what it found', async () => {
    const response = await post('/backups/resources/scan', `key=${RESOURCE}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['hx-trigger']).toContain('Scan started.');
    expect(response.body).toContain('Scanning…');
    expect(response.body).toContain('hx-trigger="every 2s"');
    await vi.waitFor(async () => {
      const cell = await app.inject({
        url: `/backups/resources/scan?key=${RESOURCE}`,
      });
      expect(cell.body).toContain(
        'name="databases" value="/data/app/app.db" checked',
      );
      expect(cell.body).not.toContain('hx-trigger="every 2s"');
      const rows = cell.body.match(/<li class="group\/database[\s\S]*?<\/li>/g);
      expect(rows).toHaveLength(1);
      expect(rows[0]).not.toContain('type="hidden"');
    });
  });

  it('changes only the databases the row showed', async () => {
    const appDb = encodeURIComponent('/data/app/app.db');
    const form = `key=${RESOURCE}&isEnabled=true&interval=1h&keepCount=2&keepDays=0`;
    const readExcluded = async () =>
      (await settings.get('backups')).resources[RESOURCE].excludedDatabases;
    await patchSettings({
      backups: {
        resources: {[RESOURCE]: {excludedDatabases: ['/data/gone.db']}},
      },
    });
    const unticked = await post(
      '/backups/resources',
      `${form}&shownDatabases=${appDb}`,
    );
    expect(unticked.statusCode).toBe(204);
    expect(await readExcluded()).toEqual(['/data/gone.db', '/data/app/app.db']);
    await post('/backups/resources', form);
    expect(await readExcluded()).toEqual(['/data/gone.db', '/data/app/app.db']);
    await post(
      '/backups/resources',
      `${form}&shownDatabases=${appDb}&databases=${appDb}`,
    );
    expect(await readExcluded()).toEqual(['/data/gone.db']);
  });

  it('refuses a malformed resource key', async () => {
    const response = await post('/backups/resources/snapshot', 'key=a%2Fb');
    expect(response.statusCode).toBe(400);
  });

  it('refuses a snapshot for a resource that is not running', async () => {
    const response = await post(
      '/backups/resources/snapshot',
      'key=ghost-uuid',
    );
    expect(response.statusCode).toBe(204);
    expect(response.headers['hx-trigger']).toContain('no longer running');
    await backupsTask.trigger();
    expect(
      (await state.get('backups')).resources['ghost-uuid'],
    ).toBeUndefined();
  });

  it('shows since when a run is active', async () => {
    const finishRun = await startHeldRun();
    try {
      const page = await app.inject({url: '/backups'});
      expect(page.body).toContain('Running since');
    } finally {
      await finishRun();
    }
    const page = await app.inject({url: '/backups'});
    expect(page.body).not.toContain('Running since');
  });
});

describe('leftover snapshots', () => {
  const READY = '/data/leftover-ready';
  const LIVE = '/data/app/app.db';
  const STOPPED = '/data/stopped/stopped.db';
  const MOVED = '/var/lib/docker/volumes/app_data/_data/app.db';
  const GHOST = '/data/ghost/ghost.db';
  const SCANNED_AT = 1700000000000;
  let resourceUuids;

  function toScanRecord(databasePath, overrides = {}) {
    return {
      databases: [{path: databasePath, services: ['web']}],
      scannedAt: SCANNED_AT,
      scanError: '',
      ...overrides,
    };
  }

  async function replaceScanRecords(resources) {
    await state.put({'backups.resources': resources});
    await state.reload();
  }

  function readToast(response) {
    return JSON.parse(response.headers['hx-trigger']).toast;
  }

  function snapshotPath(databasePath) {
    return path.join(
      root,
      READY,
      'sqlite',
      databasePath,
      `1700000000-${path.basename(databasePath)}`,
    );
  }

  function deleteLeftover(databasePath) {
    return post(
      '/backups/leftovers/delete',
      `databasePath=${encodeURIComponent(databasePath)}`,
    );
  }

  beforeEach(async () => {
    rmSync(path.join(root, READY), {recursive: true, force: true});
    for (const databasePath of [LIVE, STOPPED, MOVED, GHOST]) {
      mkdirSync(path.dirname(snapshotPath(databasePath)), {recursive: true});
      writeFileSync(snapshotPath(databasePath), 'snapshot');
    }
    writeFileSync(path.join(root, READY, 'sqlite', OWNER_MARKER), 'owned');
    resourceUuids = new Set([RESOURCE, 'other-uuid', 'stopped-uuid']);
    backupsDeps.getResourceUuids = async () => resourceUuids;
    await patchSettings({
      backups: {readyPath: READY, isVolumeScanEnabled: true},
    });
    await replaceScanRecords({
      [RESOURCE]: toScanRecord(LIVE),
      'stopped-uuid': toScanRecord(STOPPED),
      'ghost-uuid': toScanRecord(GHOST),
    });
  });

  function toDeleteVals(databasePath) {
    return `{&quot;databasePath&quot;:&quot;${databasePath}&quot;}`;
  }

  async function readLeftoverBlock() {
    return (await app.inject({url: '/backups/leftovers'})).body;
  }

  it('lists moved databases and deleted resources with a Delete button', async () => {
    const page = await app.inject({url: '/backups'});
    expect(page.body).toContain('Leftover snapshots');
    const block = await readLeftoverBlock();
    expect(block).toContain(toDeleteVals(MOVED));
    expect(block).toContain(toDeleteVals(GHOST));
    expect(block).not.toContain(`title="${LIVE}"`);
  });

  it('shows a stopped resource without a Delete button', async () => {
    const block = await readLeftoverBlock();
    expect(block).toContain(`title="${STOPPED}"`);
    expect(block).toContain('Resource not running');
    expect(block).not.toContain(toDeleteVals(STOPPED));
  });

  it('holds every saved resource that is not running while Coolify cannot list its resources', async () => {
    resourceUuids = new Set();
    const block = await readLeftoverBlock();
    expect(block).toContain(toDeleteVals(MOVED));
    expect(block).toContain(`title="${GHOST}"`);
    expect(block).not.toContain(toDeleteVals(GHOST));
  });

  it('hides the resources Coolify still has while Docker is unreachable', async () => {
    const original = backupsDeps.listContainers;
    backupsDeps.listContainers = async () => {
      throw new Error('connect ENOENT /var/run/docker.sock');
    };
    try {
      const block = await readLeftoverBlock();
      expect(block).not.toContain(`title="${LIVE}"`);
      expect(block).not.toContain(`title="${STOPPED}"`);
      expect(block).toContain(toDeleteVals(GHOST));
    } finally {
      backupsDeps.listContainers = original;
    }
  });

  it('holds Docker volume folders while volume scanning is off', async () => {
    await patchSettings({backups: {isVolumeScanEnabled: false}});
    const block = await readLeftoverBlock();
    expect(block).toContain('Volume scan off');
    expect(block).not.toContain(toDeleteVals(MOVED));
    const response = await deleteLeftover(MOVED);
    expect(readToast(response).type).toBe('error');
    expect(existsSync(snapshotPath(MOVED))).toBe(true);
  });

  it('lists nothing and refuses to delete after a scan with errors', async () => {
    await replaceScanRecords({
      [RESOURCE]: toScanRecord(LIVE, {scanError: 'Mount /data/app skipped'}),
      'stopped-uuid': toScanRecord(STOPPED),
    });
    const block = await app.inject({url: '/backups/leftovers'});
    expect(block.body).toContain('scanned without errors');
    expect(block.body).not.toContain(`title="${MOVED}"`);
    const response = await deleteLeftover(MOVED);
    expect(readToast(response).type).toBe('error');
    expect(existsSync(snapshotPath(MOVED))).toBe(true);
  });

  it('lists nothing before any scan', async () => {
    await replaceScanRecords({});
    const block = await app.inject({url: '/backups/leftovers'});
    expect(block.body).toContain('scanned without errors');
    expect(block.body).not.toContain(`title="${MOVED}"`);
  });

  it('deletes the snapshots of a leftover', async () => {
    const response = await deleteLeftover(MOVED);
    expect(response.statusCode).toBe(200);
    expect(readToast(response).type).toBe('success');
    expect(existsSync(snapshotPath(MOVED))).toBe(false);
    expect(response.body).not.toContain(`title="${MOVED}"`);
    expect(response.body).toContain(`title="${GHOST}"`);
  });

  it('refuses to delete the snapshots of a database a resource still has', async () => {
    for (const databasePath of [LIVE, STOPPED]) {
      const response = await deleteLeftover(databasePath);
      expect(readToast(response).type).toBe('error');
      expect(existsSync(snapshotPath(databasePath))).toBe(true);
    }
  });

  it('sends a toast that names a path with non-Latin letters', async () => {
    const response = await deleteLeftover('/data/şifre/veri.db');
    expect(response.statusCode).toBe(200);
    expect(readToast(response).message).toContain('/data/şifre/veri.db');
  });

  it('says when it cannot check the leftovers', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'backups-outside-'));
    try {
      rmSync(path.join(root, READY), {recursive: true, force: true});
      symlinkSync(outside, path.join(root, READY));
      const block = await app.inject({url: '/backups/leftovers'});
      expect(block.statusCode).toBe(200);
      expect(block.body).not.toContain('Leftover snapshots');
      const response = await deleteLeftover(MOVED);
      expect(readToast(response)).toMatchObject({
        type: 'error',
        message: expect.stringContaining('Cannot check the leftover snapshots'),
      });
    } finally {
      rmSync(path.join(root, READY), {force: true});
      rmSync(outside, {recursive: true, force: true});
    }
  });

  it('refuses to delete while a backup run is going', async () => {
    const finishRun = await startHeldRun();
    try {
      const response = await deleteLeftover(MOVED);
      expect(readToast(response)).toMatchObject({
        type: 'error',
        message: expect.stringContaining('task is busy'),
      });
      expect(existsSync(snapshotPath(MOVED))).toBe(true);
    } finally {
      await finishRun();
    }
  });
});
