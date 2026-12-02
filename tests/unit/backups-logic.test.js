import {describe, expect, it} from 'vitest';
import {
  evaluateHold,
  HOLD_MS,
  MAX_RUN_GAP_MS,
} from '../../src/features/backups/hold.js';
import {backupsSettingsSchema} from '../../src/features/backups/settings-schema.js';
import {
  findReadyPathProblems,
  getReadyLayout,
  getSnapshotDir,
  isInsidePath,
  parseSnapshotName,
  toSnapshotName,
} from '../../src/features/backups/layout.js';
import {
  createMountTable,
  isSkippedFilesystem,
  parseMountInfo,
} from '../../src/features/backups/mount-table.js';
import {parseLsofLines} from '../../src/features/backups/open-files.js';
import {
  toForeignResourcePaths,
  toMountSources,
} from '../../src/features/backups/sqlite-discovery.js';
import {
  isSnapshotDue,
  selectExpiredSnapshots,
} from '../../src/features/backups/sqlite-snapshot.js';

const DAY_S = 24 * 60 * 60;
const NOW_MS = 1_700_000_000_000;

function toSnapshots(epochs) {
  return epochs.map(epoch => ({name: `${epoch}-app.db`, epoch}));
}

describe('hold', () => {
  it('does not hold after a short gap', () => {
    const hold = evaluateHold({
      lastRunAt: NOW_MS - 60000,
      holdUntil: null,
      nowMs: NOW_MS,
    });
    expect(hold).toEqual({hasGap: false, holdUntil: null, isHeld: false});
  });

  it('holds for six hours after a long gap', () => {
    const hold = evaluateHold({
      lastRunAt: NOW_MS - MAX_RUN_GAP_MS - 1,
      holdUntil: null,
      nowMs: NOW_MS,
    });
    expect(hold).toEqual({
      hasGap: true,
      holdUntil: NOW_MS + HOLD_MS,
      isHeld: true,
    });
  });

  it('holds when the clock moved backwards', () => {
    const hold = evaluateHold({
      lastRunAt: NOW_MS + 1000,
      holdUntil: null,
      nowMs: NOW_MS,
    });
    expect(hold.isHeld).toBe(true);
    expect(hold.holdUntil).toBe(NOW_MS + HOLD_MS);
  });

  it('holds on the first run', () => {
    expect(
      evaluateHold({lastRunAt: null, holdUntil: null, nowMs: NOW_MS}).isHeld,
    ).toBe(true);
  });

  it('keeps an earlier hold until it ends', () => {
    const lastRunAt = NOW_MS - 60000;
    expect(
      evaluateHold({lastRunAt, holdUntil: NOW_MS + 1, nowMs: NOW_MS}).isHeld,
    ).toBe(true);
    expect(
      evaluateHold({lastRunAt, holdUntil: NOW_MS, nowMs: NOW_MS}).isHeld,
    ).toBe(false);
  });

  it('measures the gap from the end of a long run', () => {
    const hold = evaluateHold({
      lastRunAt: NOW_MS - 3 * MAX_RUN_GAP_MS,
      lastFinishedAt: NOW_MS - 60000,
      holdUntil: null,
      nowMs: NOW_MS,
    });
    expect(hold).toEqual({hasGap: false, holdUntil: null, isHeld: false});
  });

  it('holds when the clock moved behind the last finish', () => {
    const hold = evaluateHold({
      lastRunAt: NOW_MS - 60000,
      lastFinishedAt: NOW_MS + 1000,
      holdUntil: null,
      nowMs: NOW_MS,
    });
    expect(hold.isHeld).toBe(true);
  });
});

describe('ready path rules', () => {
  const backups = '/data/coolify/backups';

  it.each(['/', '/data', '/data/coolify'])('refuses %s', readyPath => {
    expect(
      findReadyPathProblems({
        readyPath,
        coolifyBackupsPath: backups,
        isCoolifyStagingEnabled: false,
      }),
    ).toHaveLength(1);
  });

  it('accepts a separate folder', () => {
    expect(
      findReadyPathProblems({
        readyPath: '/data/backup-ready',
        coolifyBackupsPath: backups,
        isCoolifyStagingEnabled: true,
      }),
    ).toEqual([]);
  });

  it('checks containment only while copying Coolify backups', () => {
    const paths = {readyPath: '/srv/b/ready', coolifyBackupsPath: '/srv/b'};
    expect(
      findReadyPathProblems({...paths, isCoolifyStagingEnabled: false}),
    ).toEqual([]);
    expect(
      findReadyPathProblems({...paths, isCoolifyStagingEnabled: true}),
    ).toEqual([expect.stringContaining('must not contain')]);
    expect(
      findReadyPathProblems({
        readyPath: '/srv',
        coolifyBackupsPath: '/srv/b',
        isCoolifyStagingEnabled: true,
      }),
    ).toEqual([expect.stringContaining('must not contain')]);
  });

  it('uses the given Coolify data folder', () => {
    expect(
      findReadyPathProblems({
        readyPath: '/mnt/volume',
        coolifyDataPath: '/mnt/volume/data/coolify',
      }),
    ).toHaveLength(1);
  });
});

describe('backups settings', () => {
  it('loads a stored interval that is no longer valid as the default', () => {
    const config = backupsSettingsSchema.parse({
      resources: {a: {isEnabled: true, interval: '30s'}},
    });
    expect(config.resources.a).toMatchObject({
      isEnabled: true,
      interval: '1h',
      excludedDatabases: [],
    });
  });

  it('moves per-service choices onto their resource once', () => {
    const config = backupsSettingsSchema.parse({
      services: {
        'a/web': {isEnabled: true, interval: '6h', keepCount: 3, keepDays: 7},
        'a/worker': {isEnabled: true, interval: '1h', keepCount: 5},
        'a/init': {isEnabled: false, interval: '10m', keepCount: 0},
        'b/app': {isEnabled: false, interval: '2h', keepCount: 4},
      },
    });
    expect(config.resources).toEqual({
      a: {
        isEnabled: true,
        interval: '1h',
        keepCount: 5,
        keepDays: 0,
        excludedDatabases: [],
        onlyServices: ['web', 'worker'],
      },
      b: {
        isEnabled: false,
        interval: '2h',
        keepCount: 4,
        keepDays: 0,
        excludedDatabases: [],
        onlyServices: null,
      },
    });
  });
});

describe('retention', () => {
  const newest = 10 * DAY_S;

  it('keeps everything when both limits are zero', () => {
    const snapshots = toSnapshots([newest, newest - 1, newest - 2]);
    expect(
      selectExpiredSnapshots(snapshots, {keepCount: 0, keepDays: 0}),
    ).toEqual([]);
  });

  it('deletes beyond keepCount', () => {
    const snapshots = toSnapshots([newest, newest - 1, newest - 2, newest - 3]);
    expect(
      selectExpiredSnapshots(snapshots, {keepCount: 2, keepDays: 0}).map(
        snapshot => snapshot.epoch,
      ),
    ).toEqual([newest - 2, newest - 3]);
  });

  it('deletes older than newest minus keepDays', () => {
    const snapshots = toSnapshots([
      newest,
      newest - DAY_S,
      newest - 2 * DAY_S,
      newest - 2 * DAY_S - 1,
    ]);
    expect(
      selectExpiredSnapshots(snapshots, {keepCount: 0, keepDays: 2}).map(
        snapshot => snapshot.epoch,
      ),
    ).toEqual([newest - 2 * DAY_S - 1]);
  });

  it('applies either limit and always keeps the newest', () => {
    const snapshots = toSnapshots([newest, newest - 5 * DAY_S]);
    expect(
      selectExpiredSnapshots(snapshots, {keepCount: 1, keepDays: 0}),
    ).toEqual([snapshots[1]]);
    expect(
      selectExpiredSnapshots(toSnapshots([newest]), {
        keepCount: 1,
        keepDays: 1,
      }),
    ).toEqual([]);
    expect(
      selectExpiredSnapshots(snapshots, {keepCount: 5, keepDays: 1}),
    ).toEqual([snapshots[1]]);
  });
});

describe('due', () => {
  it('is due without a snapshot', () => {
    expect(isSnapshotDue({newestEpoch: null, nowS: 100, intervalS: 3600})).toBe(
      true,
    );
  });

  it('is due within the 10 second tolerance', () => {
    expect(isSnapshotDue({newestEpoch: 0, nowS: 3590, intervalS: 3600})).toBe(
      true,
    );
    expect(isSnapshotDue({newestEpoch: 0, nowS: 3589, intervalS: 3600})).toBe(
      false,
    );
  });
});

describe('layout', () => {
  it('puts the work folder next to the ready folder, hidden', () => {
    expect(getReadyLayout('/data/backup-ready/')).toEqual({
      ready: '/data/backup-ready',
      coolify: '/data/backup-ready/coolify',
      sqlite: '/data/backup-ready/sqlite',
      work: '/data/.backup-ready-work',
    });
  });

  it('names snapshots by epoch seconds and database basename', () => {
    expect(toSnapshotName(1700000000, '/data/app/app.sqlite')).toBe(
      '1700000000-app.sqlite',
    );
    expect(getSnapshotDir('/data/backup-ready', '/data/app/app.sqlite')).toBe(
      '/data/backup-ready/sqlite/data/app/app.sqlite',
    );
    expect(parseSnapshotName('1700000000-app-1.db', '/data/app-1.db')).toEqual({
      name: '1700000000-app-1.db',
      epoch: 1700000000,
    });
    expect(parseSnapshotName('app.db', '/data/app.db')).toBeNull();
    expect(parseSnapshotName('2024-export.tar', '/data/app.db')).toBeNull();
    expect(parseSnapshotName('0100-app.db', '/data/app.db')).toBeNull();
  });

  it('normalises path escapes', () => {
    expect(getSnapshotDir('/ready', '/../../etc/passwd')).toBe(
      '/ready/sqlite/etc/passwd',
    );
  });

  it('tells when one path is inside another', () => {
    expect(isInsidePath('/data/a/b', '/data/a')).toBe(true);
    expect(isInsidePath('/data/a', '/data/a')).toBe(true);
    expect(isInsidePath('/data/ab', '/data/a')).toBe(false);
    expect(isInsidePath('/data', '/data/a')).toBe(false);
  });
});

describe('lsof output', () => {
  it('collects device and inode per open file', () => {
    const keys = parseLsofLines([
      'p1',
      'fcwd',
      'D0x803',
      'i2',
      'f3',
      'D0x803',
      'i12345',
      'p2',
      'f4',
      'i9',
      'f5',
      'D0x10',
      'i7',
    ]);
    expect([...keys].sort()).toEqual(['16:7', '2051:12345', '2051:2']);
  });
});

describe('mount table', () => {
  const mountInfo = [
    '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
    '23 22 0:21 / /proc rw,nosuid shared:5 - proc proc rw',
    '24 22 0:22 / /sys rw shared:6 - sysfs sysfs rw',
    '90 22 0:50 / /var/lib/docker/overlay2/abc/merged rw - overlay overlay rw',
    '91 22 8:2 / /mnt/my\\040disk rw - xfs /dev/sdb1 rw',
  ].join('\n');

  it('parses mount points and filesystem types', () => {
    const mounts = parseMountInfo(mountInfo);
    expect(mounts.get('/proc')).toBe('proc');
    expect(mounts.get('/mnt/my disk')).toBe('xfs');
  });

  it('finds the filesystem type of any path', () => {
    const table = createMountTable(parseMountInfo(mountInfo));
    expect(table.typeAt('/proc/1/fd')).toBe('proc');
    expect(table.typeAt('/var/lib/docker/overlay2/abc/merged/app')).toBe(
      'overlay',
    );
    expect(table.typeAt('/data/app')).toBe('ext4');
    expect(isSkippedFilesystem('proc')).toBe(true);
    expect(isSkippedFilesystem('ext4')).toBe(false);
    expect(isSkippedFilesystem(null)).toBe(false);
  });
});

describe('foreign resource folders', () => {
  it('lists the Coolify folders of other resources with safe names only', () => {
    expect(
      toForeignResourcePaths('own', ['own', 'other', 'other', '..', 'A b', '']),
    ).toEqual([
      '/data/coolify/applications/other',
      '/data/coolify/services/other',
      '/data/coolify/databases/other',
    ]);
  });
});

describe('mount sources', () => {
  const MOUNTS = [
    {Type: 'bind', Source: '/data/app/'},
    {Type: 'volume', Source: '/var/lib/docker/volumes/x/_data'},
    {Type: 'tmpfs', Source: ''},
    {Type: 'npipe', Source: '/pipe'},
    {Type: 'bind', Source: 'relative'},
    {Type: 'bind'},
  ];

  it('keeps absolute bind sources and leaves volumes out by default', () => {
    expect(toMountSources(MOUNTS)).toEqual(['/data/app']);
  });

  it('adds volume sources when volume scans are on', () => {
    expect(toMountSources(MOUNTS, {isVolumeScanEnabled: true})).toEqual([
      '/data/app',
      '/var/lib/docker/volumes/x/_data',
    ]);
  });

  it('never walks the whole host from a root mount', () => {
    expect(
      toMountSources([
        {Type: 'bind', Source: '/'},
        {Type: 'bind', Source: '//'},
        {Type: 'bind', Source: '/srv/app'},
      ]),
    ).toEqual(['/srv/app']);
  });
});
