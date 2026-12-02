import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {stageCoolifyBackups} from '../../src/features/backups/coolify-staging.js';
import {toInodeKey} from '../../src/features/backups/file-walk.js';
import {
  deleteLeftoverSnapshots,
  findLeftoverSnapshots,
  LEFTOVER_HOLD_REASONS,
} from '../../src/features/backups/leftover-snapshots.js';
import {
  CACHEDIR_TAG_SIGNATURE,
  claimOwnedFolder,
  ensureCacheDirTag,
  OWNER_MARKER,
} from '../../src/features/backups/layout.js';
import {resolveHostPath} from '../../src/lib/host-fs.js';
import {createMountTable} from '../../src/features/backups/mount-table.js';
import {
  listOpenFilesChecked,
  runLsof,
} from '../../src/features/backups/open-files.js';
import {discoverDatabases} from '../../src/features/backups/sqlite-discovery.js';
import {
  copyDatabaseInWorker,
  deleteExpiredSnapshots,
  listSnapshots,
  takeSnapshot,
} from '../../src/features/backups/sqlite-snapshot.js';

const MINUTE_MS = 60 * 1000;
const SOURCE = '/data/coolify/backups';
const READY = '/data/backup-ready';
const READY_COOLIFY = '/data/backup-ready/coolify';
const WORK = '/data/.backup-ready-work';

let root;

function local(hostPath) {
  return path.join(root, hostPath);
}

function writeHostFile(hostPath, {content = 'backup', ageMs = 0} = {}) {
  const localPath = local(hostPath);
  mkdirSync(path.dirname(localPath), {recursive: true});
  writeFileSync(localPath, content);
  const seconds = (Date.now() - ageMs) / 1000;
  utimesSync(localPath, seconds, seconds);
  return localPath;
}

function createSqliteFile(hostPath, rows = 3) {
  const localPath = local(hostPath);
  mkdirSync(path.dirname(localPath), {recursive: true});
  const database = new DatabaseSync(localPath);
  database.exec('create table items (id integer primary key, name text)');
  const insert = database.prepare('insert into items (name) values (?)');
  for (let index = 0; index < rows; index += 1) {
    insert.run(`item-${index}`);
  }
  database.close();
  return localPath;
}

function countRows(localPath) {
  const database = new DatabaseSync(localPath, {readOnly: true});
  try {
    return database.prepare('select count(*) as total from items').get().total;
  } finally {
    database.close();
  }
}

function markOwned(hostDir) {
  writeHostFile(`${hostDir}/${OWNER_MARKER}`, {content: 'owned'});
}

function inodeKey(localPath) {
  return toInodeKey(statSync(localPath, {bigint: true}));
}

function isSameInode(left, right) {
  return inodeKey(left) === inodeKey(right);
}

function stage(overrides = {}) {
  return stageCoolifyBackups({
    fsRoot: root,
    sourcePath: SOURCE,
    readyPath: READY_COOLIFY,
    nowMs: Date.now(),
    isHeld: false,
    listOpenFiles: async () => new Set(),
    ...overrides,
  });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'backups-test-'));
});

afterEach(() => {
  rmSync(root, {recursive: true, force: true});
});

describe('CACHEDIR.TAG', () => {
  it('writes the standard signature and repairs a wrong one', async () => {
    mkdirSync(local(SOURCE), {recursive: true});
    await ensureCacheDirTag(local(SOURCE));
    const tagPath = local(`${SOURCE}/CACHEDIR.TAG`);
    expect(readFileSync(tagPath, 'utf8')).toBe(`${CACHEDIR_TAG_SIGNATURE}\n`);
    writeFileSync(tagPath, 'wrong');
    await ensureCacheDirTag(local(SOURCE));
    expect(readFileSync(tagPath, 'utf8')).toBe(`${CACHEDIR_TAG_SIGNATURE}\n`);
  });
});

describe('Coolify staging', () => {
  it('links quiet files into the ready folder and keeps the CACHEDIR.TAG out', async () => {
    const source = writeHostFile(`${SOURCE}/app/db/dump.gz`, {
      ageMs: 31 * MINUTE_MS,
    });
    const result = await stage();
    const copy = local(`${READY_COOLIFY}/app/db/dump.gz`);
    expect(result.errors).toEqual([]);
    expect(result.staged).toEqual([path.join('app', 'db', 'dump.gz')]);
    expect(isSameInode(source, copy)).toBe(true);
    expect(existsSync(local(`${SOURCE}/CACHEDIR.TAG`))).toBe(true);
    expect(existsSync(local(`${READY_COOLIFY}/CACHEDIR.TAG`))).toBe(false);
  });

  it('waits for the quiet period', async () => {
    writeHostFile(`${SOURCE}/app/fresh.gz`, {ageMs: 5 * MINUTE_MS});
    const result = await stage();
    expect(result.staged).toEqual([]);
    expect(existsSync(local(`${READY_COOLIFY}/app/fresh.gz`))).toBe(false);
  });

  it('skips a file that a process holds open, compared by inode', async () => {
    const open = writeHostFile(`${SOURCE}/app/open.gz`, {
      ageMs: 40 * MINUTE_MS,
    });
    writeHostFile(`${SOURCE}/app/done.gz`, {ageMs: 40 * MINUTE_MS});
    const result = await stage({
      listOpenFiles: async () => new Set([inodeKey(open)]),
    });
    expect(result.staged).toEqual([path.join('app', 'done.gz')]);
    expect(existsSync(local(`${READY_COOLIFY}/app/open.gz`))).toBe(false);
  });

  it('stops staging when the open file self-check fails', async () => {
    mkdirSync(local(WORK), {recursive: true});
    writeHostFile(`${SOURCE}/app/dump.gz`, {ageMs: 40 * MINUTE_MS});
    const result = await stage({
      listOpenFiles: () =>
        listOpenFilesChecked(async () => new Set(), local(WORK)),
    });
    expect(result.staged).toEqual([]);
    expect(result.errors).toEqual([
      expect.stringContaining('Coolify staging stopped'),
    ]);
    expect(readdirSync(local(WORK))).toEqual([]);
  });

  it('passes the self-check when the lister sees the probe file', async () => {
    mkdirSync(local(WORK), {recursive: true});
    writeHostFile(`${SOURCE}/app/dump.gz`, {ageMs: 40 * MINUTE_MS});
    const probe = path.join(local(WORK), 'open-file-check');
    const result = await stage({
      listOpenFiles: () =>
        listOpenFilesChecked(
          async () => new Set([toInodeKey(await lstat(probe, {bigint: true}))]),
          local(WORK),
        ),
    });
    expect(result.errors).toEqual([]);
    expect(result.staged).toHaveLength(1);
  });

  it('reports a different file at the target and does not overwrite it', async () => {
    writeHostFile(`${SOURCE}/app/dump.gz`, {ageMs: 40 * MINUTE_MS});
    markOwned(READY_COOLIFY);
    writeHostFile(`${READY_COOLIFY}/app/dump.gz`, {content: 'other'});
    const result = await stage({isHeld: true});
    expect(result.staged).toEqual([]);
    expect(result.errors).toEqual([
      `${READY_COOLIFY}/app/dump.gz already exists, skipped ${SOURCE}/app/dump.gz`,
    ]);
    expect(readFileSync(local(`${READY_COOLIFY}/app/dump.gz`), 'utf8')).toBe(
      'other',
    );
  });

  it('a vanished source is not an error', async () => {
    const source = writeHostFile(`${SOURCE}/app/dump.gz`, {
      ageMs: 40 * MINUTE_MS,
    });
    const result = await stage({
      listOpenFiles: async () => {
        rmSync(source);
        return new Set();
      },
    });
    expect(result.errors).toEqual([]);
    expect(result.staged).toEqual([]);
  });

  it('reports a missing Coolify backups folder', async () => {
    const result = await stage();
    expect(result.errors).toEqual([
      `Coolify backups folder ${SOURCE} not found`,
    ]);
  });

  it('deletes orphan copies and empty folders', async () => {
    writeHostFile(`${SOURCE}/app/kept.gz`, {ageMs: 40 * MINUTE_MS});
    markOwned(READY_COOLIFY);
    writeHostFile(`${READY_COOLIFY}/gone/old.gz`);
    const replaced = writeHostFile(`${SOURCE}/app/replaced.gz`, {
      ageMs: 40 * MINUTE_MS,
    });
    mkdirSync(local(`${READY_COOLIFY}/app`), {recursive: true});
    writeHostFile(`${READY_COOLIFY}/app/replaced.gz`, {content: 'stale'});
    const result = await stage();
    expect(result.deleted.sort()).toEqual(
      [path.join('app', 'replaced.gz'), path.join('gone', 'old.gz')].sort(),
    );
    expect(existsSync(local(`${READY_COOLIFY}/gone`))).toBe(false);
    expect(existsSync(local(`${READY_COOLIFY}/app/replaced.gz`))).toBe(false);
    expect(existsSync(replaced)).toBe(true);
    expect(existsSync(local(`${READY_COOLIFY}/app/kept.gz`))).toBe(true);
    expect(existsSync(local(`${READY_COOLIFY}/${OWNER_MARKER}`))).toBe(true);
  });

  it('marks a new or empty ready folder as its own', async () => {
    writeHostFile(`${SOURCE}/app/dump.gz`, {ageMs: 40 * MINUTE_MS});
    const result = await stage();
    expect(result.errors).toEqual([]);
    expect(result.staged).toHaveLength(1);
    expect(existsSync(local(`${READY_COOLIFY}/${OWNER_MARKER}`))).toBe(true);
  });

  it('leaves a ready folder with foreign files and no marker alone', async () => {
    writeHostFile(`${SOURCE}/app/dump.gz`, {ageMs: 40 * MINUTE_MS});
    writeHostFile(`${READY_COOLIFY}/postgres/data.db`, {content: 'coolify'});
    const result = await stage();
    expect(result.staged).toEqual([]);
    expect(result.deleted).toEqual([]);
    expect(result.errors).toEqual([
      expect.stringContaining('holds files this panel did not write'),
    ]);
    expect(existsSync(local(`${READY_COOLIFY}/postgres/data.db`))).toBe(true);
    expect(existsSync(local(`${READY_COOLIFY}/app/dump.gz`))).toBe(false);
    expect(existsSync(local(`${READY_COOLIFY}/${OWNER_MARKER}`))).toBe(false);
  });

  it('refuses a marker that is not a file and a ready folder that is a symlink', async () => {
    mkdirSync(local(`${READY}/a/${OWNER_MARKER}`), {recursive: true});
    await expect(
      claimOwnedFolder(local(`${READY}/a`), `${READY}/a`),
    ).rejects.toThrow('did not write');
    mkdirSync(local('/elsewhere'), {recursive: true});
    symlinkSync(local('/elsewhere'), local(`${READY}/b`));
    await expect(
      claimOwnedFolder(local(`${READY}/b`), `${READY}/b`),
    ).rejects.toThrow('is not a folder');
    expect(readdirSync(local('/elsewhere'))).toEqual([]);
  });

  it('deletes nothing while the source folder has no files', async () => {
    mkdirSync(local(SOURCE), {recursive: true});
    markOwned(READY_COOLIFY);
    writeHostFile(`${READY_COOLIFY}/app/dump.gz`);
    const result = await stage();
    expect(result.deleted).toEqual([]);
    expect(result.isOrphanCheckSkipped).toBe(true);
    expect(existsSync(local(`${READY_COOLIFY}/app/dump.gz`))).toBe(true);
  });

  it('stops a walk on an abort signal', async () => {
    writeHostFile(`${SOURCE}/app/dump.gz`, {ageMs: 40 * MINUTE_MS});
    const controller = new AbortController();
    controller.abort(new Error('run timed out'));
    await expect(stage({signal: controller.signal})).rejects.toThrow(
      'run timed out',
    );
    expect(existsSync(local(`${READY_COOLIFY}/app/dump.gz`))).toBe(false);
  });

  it('deletes nothing while held', async () => {
    writeHostFile(`${SOURCE}/app/kept.gz`, {ageMs: 40 * MINUTE_MS});
    markOwned(READY_COOLIFY);
    writeHostFile(`${READY_COOLIFY}/gone/old.gz`);
    const result = await stage({isHeld: true});
    expect(result.deleted).toEqual([]);
    expect(existsSync(local(`${READY_COOLIFY}/gone/old.gz`))).toBe(true);
    expect(result.staged).toEqual([path.join('app', 'kept.gz')]);
  });
});

describe('lsof', () => {
  it.runIf(existsSync('/usr/sbin/lsof') || existsSync('/usr/bin/lsof'))(
    'sees a file this process holds open',
    async () => {
      mkdirSync(local(WORK), {recursive: true});
      const keys = await listOpenFilesChecked(() => runLsof(), local(WORK));
      expect(keys.size).toBeGreaterThan(0);
    },
    60000,
  );
});

describe('SQLite discovery', () => {
  const noMounts = createMountTable(new Map());

  function discover(sources, mountTable = noMounts) {
    return discoverDatabases({
      fsRoot: root,
      sources,
      excludedPaths: [READY, WORK],
      mountTable,
    });
  }

  it('finds databases at any depth by header and skips the rest', async () => {
    createSqliteFile('/data/app/deep/a/b/c/app.db');
    createSqliteFile('/data/app/data.bin');
    writeHostFile('/data/app/notes.db', {content: 'x'.repeat(500)});
    writeHostFile('/data/app/tiny.db', {content: 'SQLite format 3\u0000'});
    const result = await discover(['/data/app']);
    expect(result.databases.map(database => database.path)).toEqual([
      '/data/app/data.bin',
      '/data/app/deep/a/b/c/app.db',
    ]);
  });

  it('counts a database seen through two mounts once', async () => {
    createSqliteFile('/srv/app/app.db');
    const result = await discover(['/srv/app', '/srv']);
    expect(result.databases).toHaveLength(1);
  });

  it('walks the Coolify folder as a source after a wider source skipped it', async () => {
    createSqliteFile('/data/coolify/app.db');
    const result = await discover(['/data', '/data/coolify']);
    expect(result.databases.map(database => database.path)).toEqual([
      '/data/coolify/app.db',
    ]);
  });

  it('dedupes hard links to the same database', async () => {
    const database = createSqliteFile('/srv/one/app.db');
    mkdirSync(local('/srv/two'), {recursive: true});
    linkSync(database, local('/srv/two/app.db'));
    const result = await discover(['/srv/one', '/srv/two']);
    expect(result.databases).toHaveLength(1);
  });

  it('skips the ready and work folders even through a parent mount', async () => {
    createSqliteFile(`${READY}/sqlite/data/app/app.db/1-app.db`);
    createSqliteFile(`${WORK}/snapshot-x/1-app.db`);
    createSqliteFile('/data/app/app.db');
    const result = await discover(['/data', READY]);
    expect(result.databases.map(database => database.path)).toEqual([
      '/data/app/app.db',
    ]);
  });

  it('skips the image layers Docker and containerd keep', async () => {
    createSqliteFile('/var/lib/docker/volumes/app/_data/app.db');
    createSqliteFile('/var/lib/docker/overlay2/abc/diff/layer.db');
    createSqliteFile(
      '/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/1/fs/layer.db',
    );
    const result = await discover(['/var/lib']);
    expect(result.databases.map(database => database.path)).toEqual([
      '/var/lib/docker/volumes/app/_data/app.db',
    ]);
    expect(result.errors).toEqual([]);
  });

  it('skips virtual filesystems by type', async () => {
    createSqliteFile('/data/app/app.db');
    createSqliteFile('/data/app/proc/fake.db');
    createSqliteFile('/data/layers/merged/layer.db');
    const mountTable = createMountTable(
      new Map([
        ['/', 'ext4'],
        ['/data/app/proc', 'proc'],
        ['/data/layers', 'overlay'],
      ]),
    );
    const result = await discover(['/data'], mountTable);
    expect(result.databases.map(database => database.path)).toEqual([
      '/data/app/app.db',
    ]);
  });

  it('accepts a single file bind mount', async () => {
    createSqliteFile('/data/app/app.db');
    const result = await discover(['/data/app/app.db']);
    expect(result.databases.map(database => database.path)).toEqual([
      '/data/app/app.db',
    ]);
  });

  it('does not follow symlinks', async () => {
    createSqliteFile('/elsewhere/secret.db');
    mkdirSync(local('/data/app'), {recursive: true});
    symlinkSync(local('/elsewhere'), local('/data/app/link'));
    const result = await discover(['/data/app']);
    expect(result.databases).toEqual([]);
  });
});

describe('SQLite snapshot', () => {
  const DATABASE = '/data/app/app.db';
  const SNAPSHOT_DIR = `${READY}/sqlite${DATABASE}`;

  beforeEach(() => {
    mkdirSync(local(WORK), {recursive: true});
  });

  it('writes a consistent, private, hard-linked snapshot named by epoch', async () => {
    createSqliteFile(DATABASE, 5);
    const result = await takeSnapshot({
      fsRoot: root,
      readyPath: READY,
      workPath: WORK,
      databasePath: DATABASE,
      nowS: 1700000000,
    });
    expect(result.name).toBe('1700000000-app.db');
    const snapshot = local(`${SNAPSHOT_DIR}/1700000000-app.db`);
    expect(countRows(snapshot)).toBe(5);
    expect(lstatSync(snapshot).mode & 0o777).toBe(0o600);
    expect(readdirSync(local(WORK))).toEqual([]);
  });

  it('fails and leaves nothing when quick_check is not ok', async () => {
    createSqliteFile(DATABASE);
    await expect(
      takeSnapshot({
        fsRoot: root,
        readyPath: READY,
        workPath: WORK,
        databasePath: DATABASE,
        nowS: 1700000000,
        copyDatabase: async ({target}) => {
          writeFileSync(target, 'broken');
          return {quickCheck: 'row 1 missing from index'};
        },
      }),
    ).rejects.toThrow('quick_check failed: row 1 missing from index');
    expect(existsSync(local(SNAPSHOT_DIR))).toBe(false);
    expect(readdirSync(local(WORK))).toEqual([]);
  });

  it('fails on a file that is not a database', async () => {
    writeHostFile(DATABASE, {content: 'x'.repeat(200)});
    await expect(
      copyDatabaseInWorker({
        source: local(DATABASE),
        target: path.join(local(WORK), 'out.db'),
      }),
    ).rejects.toThrow();
  });

  it('applies retention on disk and keeps the newest', async () => {
    for (const epoch of [100, 200, 300, 400]) {
      writeHostFile(`${SNAPSHOT_DIR}/${epoch}-app.db`);
    }
    writeHostFile(`${SNAPSHOT_DIR}/notes.txt`);
    writeHostFile(`${SNAPSHOT_DIR}/50-export.tar`);
    const deleted = await deleteExpiredSnapshots({
      fsRoot: root,
      readyPath: READY,
      databasePath: DATABASE,
      keepCount: 2,
      keepDays: 0,
    });
    expect(deleted).toEqual({
      deleted: ['200-app.db', '100-app.db'],
      errors: [],
    });
    const remaining = await listSnapshots(local(SNAPSHOT_DIR), DATABASE);
    expect(remaining.map(snapshot => snapshot.name)).toEqual([
      '400-app.db',
      '300-app.db',
    ]);
    expect(existsSync(local(`${SNAPSHOT_DIR}/notes.txt`))).toBe(true);
    expect(existsSync(local(`${SNAPSHOT_DIR}/50-export.tar`))).toBe(true);
  });

  it('keeps deleting after one expired snapshot fails', async () => {
    for (const epoch of [100, 200, 300, 400]) {
      writeHostFile(`${SNAPSHOT_DIR}/${epoch}-app.db`);
    }
    const result = await deleteExpiredSnapshots({
      fsRoot: root,
      readyPath: READY,
      databasePath: DATABASE,
      keepCount: 1,
      keepDays: 0,
      removeFile: async filePath => {
        if (filePath.endsWith('300-app.db')) {
          throw new Error('EBUSY');
        }
        rmSync(filePath);
      },
    });
    expect(result.deleted).toEqual(['200-app.db', '100-app.db']);
    expect(result.errors).toEqual(['Cannot delete 300-app.db: EBUSY']);
    expect(existsSync(local(`${SNAPSHOT_DIR}/300-app.db`))).toBe(true);
  });

  it('counts a snapshot that already exists under that name as done', async () => {
    createSqliteFile(DATABASE);
    const args = {
      fsRoot: root,
      readyPath: READY,
      workPath: WORK,
      databasePath: DATABASE,
      nowS: 1700000000,
    };
    await takeSnapshot(args);
    await expect(takeSnapshot(args)).resolves.toEqual({
      name: '1700000000-app.db',
    });
    expect(readdirSync(local(SNAPSHOT_DIR))).toEqual(['1700000000-app.db']);
    expect(readdirSync(local(WORK))).toEqual([]);
  });

  it('stops a snapshot worker that runs too long', async () => {
    createSqliteFile(DATABASE);
    const lock = new DatabaseSync(local(DATABASE));
    lock.exec('begin exclusive');
    try {
      await expect(
        copyDatabaseInWorker({
          source: local(DATABASE),
          target: path.join(local(WORK), 'out.db'),
          timeoutMs: 100,
          busyTimeoutMs: 2000,
        }),
      ).rejects.toThrow('took longer than 100 ms and was stopped');
    } finally {
      lock.exec('rollback');
      lock.close();
    }
  });

  it('stops a snapshot worker when the run is aborted', async () => {
    createSqliteFile(DATABASE);
    const controller = new AbortController();
    controller.abort(new Error('run timed out'));
    await expect(
      copyDatabaseInWorker({
        source: local(DATABASE),
        target: path.join(local(WORK), 'out.db'),
        signal: controller.signal,
      }),
    ).rejects.toThrow('run timed out');
  });
});

describe('leftover snapshots', () => {
  const SQLITE = `${READY}/sqlite`;
  const LIVE = '/data/app/app.db';
  const MOVED = '/var/lib/docker/volumes/app_data/_data/app.db';

  function writeSnapshots(databasePath, epochs) {
    for (const epoch of epochs) {
      writeHostFile(
        `${SQLITE}${databasePath}/${epoch}-${path.basename(databasePath)}`,
      );
    }
  }

  function findLeftovers(overrides = {}) {
    return findLeftoverSnapshots({
      fsRoot: root,
      readyPath: READY,
      managedPaths: [LIVE],
      notRunningPaths: [],
      isVolumeScanEnabled: true,
      ...overrides,
    });
  }

  function deleteMoved(overrides = {}) {
    return deleteLeftoverSnapshots({
      fsRoot: root,
      readyPath: READY,
      databasePath: MOVED,
      ...overrides,
    });
  }

  it('lists the snapshot folders of databases no resource has any more', async () => {
    markOwned(SQLITE);
    writeSnapshots(LIVE, [100]);
    writeSnapshots(MOVED, [100, 300]);
    writeHostFile(`${SQLITE}${MOVED}/notes.txt`);
    writeHostFile(`${SQLITE}${MOVED}/2024-export.tar`);
    writeHostFile(`${SQLITE}/data/restored/2024-export.tar`);
    await expect(findLeftovers()).resolves.toEqual([
      {
        databasePath: MOVED,
        snapshotCount: 2,
        newestSnapshotAt: 300000,
        holdReason: null,
      },
    ]);
  });

  it('holds the folders of stopped resources and, while volume scanning is off, of Docker volumes', async () => {
    const moved = '/data/old/app.db';
    const stopped = '/var/lib/docker/volumes/stopped/_data/stopped.db';
    const customRootVolume = '/mnt/docker/volumes/cache/_data/cache.db';
    markOwned(SQLITE);
    for (const databasePath of [MOVED, stopped, customRootVolume, moved]) {
      writeSnapshots(databasePath, [100]);
    }
    const leftovers = await findLeftovers({
      notRunningPaths: [stopped],
      isVolumeScanEnabled: false,
    });
    expect(
      Object.fromEntries(
        leftovers.map(leftover => [leftover.databasePath, leftover.holdReason]),
      ),
    ).toEqual({
      [customRootVolume]: LEFTOVER_HOLD_REASONS.volumeScanOff,
      [moved]: null,
      [MOVED]: LEFTOVER_HOLD_REASONS.volumeScanOff,
      [stopped]: LEFTOVER_HOLD_REASONS.notRunning,
    });
  });

  it('lists nothing in a sqlite folder the panel does not own', async () => {
    writeSnapshots(MOVED, [100]);
    await expect(findLeftovers()).resolves.toEqual([]);
  });

  it('deletes the snapshots and the emptied folders of one database', async () => {
    const sibling = '/var/lib/docker/volumes/app_data/_data/cache.db';
    markOwned(SQLITE);
    writeSnapshots(MOVED, [100, 300]);
    writeSnapshots(sibling, [200]);
    const leftoverDeletion = await deleteMoved();
    expect(leftoverDeletion).toEqual({
      deleted: ['300-app.db', '100-app.db'],
      errors: [],
    });
    expect(existsSync(local(`${SQLITE}${MOVED}`))).toBe(false);
    expect(existsSync(local(`${SQLITE}${sibling}/200-cache.db`))).toBe(true);
    expect(existsSync(local(`${SQLITE}/${OWNER_MARKER}`))).toBe(true);
  });

  it('keeps files it did not write and the folder that holds them', async () => {
    markOwned(SQLITE);
    writeSnapshots(MOVED, [100]);
    writeHostFile(`${SQLITE}${MOVED}/notes.txt`);
    writeHostFile(`${SQLITE}${MOVED}/2024-export.tar`);
    await deleteMoved();
    expect(readdirSync(local(`${SQLITE}${MOVED}`)).sort()).toEqual([
      '2024-export.tar',
      'notes.txt',
    ]);
  });

  it('reports a folder it cannot remove after deleting the snapshots', async () => {
    markOwned(SQLITE);
    writeSnapshots(MOVED, [100]);
    const leftoverDeletion = await deleteMoved({
      removeDir: async () => {
        throw Object.assign(new Error('EACCES: permission denied'), {
          code: 'EACCES',
        });
      },
    });
    expect(leftoverDeletion.deleted).toEqual(['100-app.db']);
    expect(leftoverDeletion.errors).toEqual([
      `Cannot remove ${SQLITE}${MOVED}: EACCES: permission denied`,
    ]);
  });
});

describe('host path resolver', () => {
  it('follows a symlink inside the host root', async () => {
    mkdirSync(local('/mnt/volume/data'), {recursive: true});
    symlinkSync(local('/mnt/volume/data'), local('/data'));
    await expect(
      resolveHostPath('/data/backup-ready/sqlite', {fsRoot: root}),
    ).resolves.toBe('/mnt/volume/data/backup-ready/sqlite');
    await expect(resolveHostPath('/plain', {fsRoot: root})).resolves.toBe(
      '/plain',
    );
  });

  it('refuses a symlink that leaves the host root', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'backups-outside-'));
    try {
      symlinkSync(outside, local('/data'));
      await expect(
        resolveHostPath('/data/backup-ready', {fsRoot: root}),
      ).rejects.toThrow('leads outside the host root');
    } finally {
      rmSync(outside, {recursive: true, force: true});
    }
  });

  it('asks the host realpath through chroot and walks up missing folders', async () => {
    const script = path.join(root, 'fake-chroot');
    writeFileSync(
      script,
      [
        '#!/bin/sh',
        'if [ "$4" = "/data" ]; then echo /mnt/volume/data; exit 0; fi',
        'echo "realpath: $4: No such file or directory" >&2',
        'exit 1',
      ].join('\n'),
      {mode: 0o755},
    );
    await expect(
      resolveHostPath('/data/backup-ready/coolify', {
        fsRoot: '/host',
        isChroot: true,
        chrootCommand: script,
      }),
    ).resolves.toBe('/mnt/volume/data/backup-ready/coolify');
  });

  it('refuses an unusable answer from the host realpath', async () => {
    const script = path.join(root, 'fake-chroot');
    writeFileSync(script, '#!/bin/sh\necho ../escape\n', {mode: 0o755});
    await expect(
      resolveHostPath('/data', {
        fsRoot: '/host',
        isChroot: true,
        chrootCommand: script,
      }),
    ).rejects.toThrow('invalid path');
  });
});
