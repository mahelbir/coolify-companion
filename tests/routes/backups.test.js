import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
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
  it('saves valid folders', async () => {
    const response = await post(
      '/backups/settings',
      'isCoolifyStagingEnabled=true&isVolumeScanEnabled=true&readyPath=/srv/ready/&coolifyBackupsPath=/data/coolify/backups',
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers['hx-trigger']).toContain('Backup settings saved.');
    expect(await settings.get('backups')).toMatchObject({
      isCoolifyStagingEnabled: true,
      isVolumeScanEnabled: true,
      readyPath: '/srv/ready',
    });
    const off = await post(
      '/backups/settings',
      'readyPath=/data/backup-ready&coolifyBackupsPath=/data/coolify/backups',
    );
    expect(off.statusCode).toBe(200);
    expect(await settings.get('backups')).toMatchObject({
      isCoolifyStagingEnabled: false,
      isVolumeScanEnabled: false,
    });
  });

  it('refuses relative and nested folders', async () => {
    const relative = await post(
      '/backups/settings',
      'readyPath=ready&coolifyBackupsPath=/data/coolify/backups',
    );
    expect(relative.statusCode).toBe(400);
    const nested = await post(
      '/backups/settings',
      'isCoolifyStagingEnabled=true&readyPath=/data/coolify/backups/ready&coolifyBackupsPath=/data/coolify/backups',
    );
    expect(nested.statusCode).toBe(400);
    expect(nested.headers['hx-trigger']).toContain('must not contain');
  });

  it.each([
    ['/', 'cannot be the root folder'],
    ['/data', 'data folder'],
    ['/data/coolify', 'data folder'],
    ['/data/coolify/', 'data folder'],
  ])('refuses %s as the ready folder', async (readyPath, message) => {
    const response = await post(
      '/backups/settings',
      `readyPath=${encodeURIComponent(readyPath)}&coolifyBackupsPath=/srv/coolify-backups`,
    );
    expect(response.statusCode).toBe(400);
    expect(response.headers['hx-trigger']).toContain(message);
  });

  it('checks the Coolify backups folder only while staging is on', async () => {
    await post(
      '/backups/settings',
      'isCoolifyStagingEnabled=true&readyPath=/data/backup-ready&coolifyBackupsPath=/srv/coolify-backups',
    );
    const off = await post(
      '/backups/settings',
      'readyPath=/srv/coolify-backups/ready&coolifyBackupsPath=relative',
    );
    expect(off.statusCode).toBe(200);
    expect(await settings.get('backups')).toMatchObject({
      isCoolifyStagingEnabled: false,
      readyPath: '/srv/coolify-backups/ready',
      coolifyBackupsPath: '/srv/coolify-backups',
    });
    const missing = await post('/backups/settings', 'readyPath=/srv/ready');
    expect(missing.statusCode).toBe(200);
    const on = await post(
      '/backups/settings',
      'isCoolifyStagingEnabled=true&readyPath=/srv/ready&coolifyBackupsPath=relative',
    );
    expect(on.statusCode).toBe(400);
    expect(on.headers['hx-trigger']).toContain('must be an absolute path');
    const onNested = await post(
      '/backups/settings',
      'isCoolifyStagingEnabled=true&readyPath=/srv/coolify-backups/ready&coolifyBackupsPath=/srv/coolify-backups',
    );
    expect(onNested.statusCode).toBe(400);
    await post(
      '/backups/settings',
      'readyPath=/data/backup-ready&isCoolifyStagingEnabled=true&coolifyBackupsPath=/data/coolify/backups',
    );
  });

  it('shows the Coolify backups folder field only while staging is on', async () => {
    const page = await app.inject({url: '/backups'});
    expect(page.body).toContain('Stage Coolify backups');
    expect(page.body).toContain('x-show="isStaging"');
    expect(page.body).toContain('x-model="isStaging"');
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
    try {
      await started;
      const page = await app.inject({url: '/backups'});
      expect(page.body).toContain('Running since');
    } finally {
      backupsDeps.listContainers = original;
      release();
      await run;
    }
    const page = await app.inject({url: '/backups'});
    expect(page.body).not.toContain('Running since');
  });
});
