import {omit} from 'es-toolkit';
import ms from 'ms';
import {groupResources} from '../../lib/docker.js';
import {resolveHostPath} from '../../lib/host-fs.js';
import {createLogger} from '../../lib/logger.js';
import {QUIET_PERIOD_MS} from './coolify-staging.js';
import {describeError} from './file-walk.js';
import {HOLD_MS, MAX_RUN_GAP_MS} from './hold.js';
import {COOLIFY_BACKUPS_PATH} from './layout.js';
import {
  deleteLeftoverSnapshots,
  findLeftoverSnapshots,
} from './leftover-snapshots.js';
import {groupBackupResources} from './runner.js';
import {
  backupsDeps,
  getBackupsRunner,
  patchBackupsState,
  readBackupsSettings,
  readBackupsState,
} from './runtime.js';
import {getResourceSettings, isDatabaseExcluded} from './settings-schema.js';
import {backupsTask} from './task.js';

const logger = createLogger('backups');

export const BACKUP_FILTERS = Object.freeze([
  {key: 'all', label: 'All', match: () => true},
  {key: 'enabled', label: 'Enabled', match: row => row.settings.isEnabled},
  {key: 'sqlite', label: 'With SQLite', match: row => row.databases.length > 0},
  {
    key: 'errors',
    label: 'Errors',
    match: row => row.lastSnapshot?.status === 'error',
  },
]);

const HOLD_DURATION = ms(HOLD_MS, {long: true});
const RUN_GAP_DURATION = ms(MAX_RUN_GAP_MS, {long: true});
const QUIET_PERIOD_DURATION = ms(QUIET_PERIOD_MS, {long: true});

const pendingSnapshots = new Set();
const pendingScans = new Set();
let activeScan = null;

function describeRunActivity(current) {
  const isRunning = backupsTask.isRunning;
  const isStarted =
    current.lastRunAt !== null &&
    current.lastRunAt > (current.lastFinishedAt ?? 0);
  return {
    isRunning,
    runningSince: isRunning && isStarted ? current.lastRunAt : null,
  };
}

export async function loadBackupsOverview() {
  const [config, current] = await Promise.all([
    readBackupsSettings(),
    readBackupsState(),
  ]);
  return {
    config: omit(config, ['resources']),
    backups: omit(current, ['resources']),
    holdDuration: HOLD_DURATION,
    runGapDuration: RUN_GAP_DURATION,
    quietPeriodDuration: QUIET_PERIOD_DURATION,
    coolifyBackupsPath: COOLIFY_BACKUPS_PATH,
    isHeld: current.holdUntil !== null && backupsDeps.now() < current.holdUntil,
    isScanning: isScanning(),
    run: describeRunActivity(current),
  };
}

export function toDomId(key) {
  return `backup-${Buffer.from(key).toString('base64url')}`;
}

export function isScanning() {
  return activeScan !== null;
}

export function isSnapshotPending(key) {
  return pendingSnapshots.has(key);
}

async function runScan() {
  const startedAt = backupsDeps.now();
  await patchBackupsState({scan: {startedAt, finishedAt: null, error: ''}});
  let error;
  try {
    const result = await getBackupsRunner().scan();
    error = result.errors.join('\n');
  } catch (scanError) {
    error = describeError(scanError);
  }
  await patchBackupsState({
    scan: {startedAt, finishedAt: backupsDeps.now(), error},
  });
}

export function startScan() {
  if (activeScan !== null) {
    return activeScan;
  }
  activeScan = runScan()
    .catch(error => logger.error({err: error}, 'SQLite scan failed'))
    .finally(() => {
      activeScan = null;
    });
  return activeScan;
}

export function startResourceScan(key) {
  if (activeScan !== null || pendingScans.has(key)) {
    return null;
  }
  pendingScans.add(key);
  return getBackupsRunner()
    .scan({resourceKey: key})
    .catch(async error => {
      logger.error({err: error}, `SQLite scan of ${key} failed`);
      await patchBackupsState({
        resources: {[key]: {scanError: describeError(error)}},
      });
    })
    .finally(() => pendingScans.delete(key));
}

export function startSnapshot(key) {
  if (pendingSnapshots.has(key)) {
    return null;
  }
  pendingSnapshots.add(key);
  return backupsTask
    .trigger({resourceKey: key, isForced: true})
    .catch(error => logger.error({err: error}, `Snapshot of ${key} failed`))
    .finally(() => pendingSnapshots.delete(key));
}

async function loadContainers() {
  try {
    return {containers: await backupsDeps.listContainers(), dockerError: null};
  } catch (error) {
    return {containers: [], dockerError: describeError(error)};
  }
}

function toScanState(key, {saved, settings, serviceNames}) {
  return {
    key,
    domId: toDomId(key),
    databases: (saved?.databases ?? []).map(database => ({
      ...database,
      isIncluded: !isDatabaseExcluded(settings, database),
    })),
    hasSeveralServices: serviceNames.length > 1,
    scannedAt: saved?.scannedAt ?? null,
    scanError: saved?.scanError ?? '',
    isScanPending: pendingScans.has(key),
  };
}

function toRow(group, {config, current, links}) {
  const saved = current.resources[group.key];
  const settings = getResourceSettings(config.resources, group.key);
  return {
    ...toScanState(group.key, {
      saved,
      settings,
      serviceNames: group.serviceNames,
    }),
    projectName: group.projectName,
    environmentName: group.environmentName,
    resourceName: group.resourceName,
    service: group.serviceNames.join(', '),
    serviceLabel: group.serviceLabel,
    image: group.containers.map(container => container.image).join(' '),
    name: group.containers.map(container => container.name).join(', '),
    link: links.get(group.project) ?? null,
    settings,
    lastSnapshot: saved?.lastSnapshot ?? null,
    isSnapshotPending: pendingSnapshots.has(group.key),
  };
}

export async function loadBackupRows() {
  const [config, current, {containers, dockerError}, links] = await Promise.all(
    [
      readBackupsSettings(),
      readBackupsState(),
      loadContainers(),
      Promise.resolve(backupsDeps.getResourceLinks()).catch(() => new Map()),
    ],
  );
  const rows = [...groupBackupResources(containers).values()].map(group =>
    toRow(group, {config, current, links}),
  );
  return {rows, dockerError};
}

async function loadResourcePresence() {
  const [resourceUuids, {containers, dockerError}] = await Promise.all([
    Promise.resolve(backupsDeps.getResourceUuids()).catch(() => new Set()),
    loadContainers(),
  ]);
  return {
    runningKeys: new Set(containers.map(container => container.project)),
    coolifyKeys: resourceUuids.size === 0 ? null : resourceUuids,
    isDockerReachable: dockerError === null,
  };
}

function groupScanRecords(resources, presence) {
  const managed = [];
  const notRunning = [];
  for (const [key, scanRecord] of Object.entries(resources)) {
    const isInCoolify = presence.coolifyKeys?.has(key) ?? true;
    if (
      presence.runningKeys.has(key) ||
      (isInCoolify && !presence.isDockerReachable)
    ) {
      managed.push(scanRecord);
    } else if (isInCoolify) {
      notRunning.push(scanRecord);
    }
  }
  return {managed, notRunning};
}

function toDatabasePaths(scanRecords) {
  return scanRecords.flatMap(scanRecord =>
    scanRecord.databases.map(database => database.path),
  );
}

export async function loadLeftoverSnapshots() {
  const [config, current, presence] = await Promise.all([
    readBackupsSettings(),
    readBackupsState(),
    loadResourcePresence(),
  ]);
  const {managed, notRunning} = groupScanRecords(current.resources, presence);
  const readyPath = await resolveHostPath(config.readyPath, {
    fsRoot: backupsDeps.fsRoot,
  });
  const leftovers = await findLeftoverSnapshots({
    fsRoot: backupsDeps.fsRoot,
    readyPath,
    managedPaths: toDatabasePaths(managed),
    notRunningPaths: toDatabasePaths(notRunning),
    isVolumeScanEnabled: config.isVolumeScanEnabled,
  });
  const scanRecords = [...managed, ...notRunning];
  return {
    leftovers,
    readyPath,
    isUncertain:
      !scanRecords.some(scanRecord => scanRecord.scannedAt !== null) ||
      scanRecords.some(scanRecord => scanRecord.scanError !== ''),
  };
}

async function removeCheckedLeftover(databasePath) {
  let leftoverCheck;
  try {
    leftoverCheck = await loadLeftoverSnapshots();
  } catch (error) {
    return {checkError: describeError(error)};
  }
  const {leftovers, readyPath, isUncertain} = leftoverCheck;
  if (isUncertain) {
    return {isUncertain};
  }
  const leftover = leftovers.find(
    candidate => candidate.databasePath === databasePath,
  );
  if (!leftover) {
    return {isLeftover: false};
  }
  if (leftover.holdReason !== null) {
    return {isLeftover: true, holdReason: leftover.holdReason};
  }
  const snapshotDeletion = await deleteLeftoverSnapshots({
    fsRoot: backupsDeps.fsRoot,
    readyPath,
    databasePath,
  });
  return {isLeftover: true, ...snapshotDeletion};
}

export async function removeLeftoverSnapshots(databasePath) {
  const leftoverRemoval = await backupsTask.runIfIdle(() =>
    removeCheckedLeftover(databasePath),
  );
  return leftoverRemoval ?? {isTaskBusy: true};
}

export async function loadBackupRow(key) {
  const {rows, dockerError} = await loadBackupRows();
  return {row: rows.find(row => row.key === key) ?? null, dockerError};
}

export async function loadResourceScan(key) {
  const [config, current, {containers}] = await Promise.all([
    readBackupsSettings(),
    readBackupsState(),
    loadContainers(),
  ]);
  return toScanState(key, {
    saved: current.resources[key],
    settings: getResourceSettings(config.resources, key),
    serviceNames:
      groupResources(
        containers.filter(container => container.project === key),
      )[0]?.serviceNames ?? [],
  });
}

export async function loadResourceStatus(key) {
  const current = await readBackupsState();
  return {
    key,
    domId: toDomId(key),
    lastSnapshot: current.resources[key]?.lastSnapshot ?? null,
    isSnapshotPending: pendingSnapshots.has(key),
  };
}
