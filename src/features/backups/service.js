import {uniq} from 'es-toolkit';
import {createLogger} from '../../lib/logger.js';
import {describeError} from './file-walk.js';
import {groupBackupResources} from './runner.js';
import {
  backupsDeps,
  getBackupsRunner,
  patchBackupsState,
  readBackupsSettings,
  readBackupsState,
} from './runtime.js';
import {getResourceSettings} from './settings-schema.js';
import {backupsTask} from './task.js';

const logger = createLogger('backups');

export const BACKUP_FILTERS = Object.freeze([
  {key: 'sqlite', label: 'With SQLite', match: row => row.databases.length > 0},
  {key: 'all', label: 'All', match: () => true},
  {key: 'enabled', label: 'Enabled', match: row => row.settings.isEnabled},
  {
    key: 'errors',
    label: 'Errors',
    match: row => row.lastSnapshot?.status === 'error',
  },
]);
export const BACKUP_FILTER_KEYS = BACKUP_FILTERS.map(filter => filter.key);

const pendingSnapshots = new Set();
const pendingScans = new Set();
let activeScan = null;

export function describeRunActivity(current) {
  const isRunning = backupsTask.isRunning;
  const isStarted =
    current.lastRunAt !== null &&
    current.lastRunAt > (current.lastFinishedAt ?? 0);
  return {
    isRunning,
    runningSince: isRunning && isStarted ? current.lastRunAt : null,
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

function toScanState(key, {saved, settings, services}) {
  const excluded = new Set(settings.excludedDatabases);
  return {
    key,
    domId: toDomId(key),
    databases: (saved?.databases ?? []).map(database => ({
      ...database,
      isIncluded: !excluded.has(database.path),
    })),
    hasSeveralServices: services.length > 1,
    scannedAt: saved?.scannedAt ?? null,
    scanError: saved?.scanError ?? '',
    isScanPending: pendingScans.has(key),
  };
}

function toRow(group, {config, current, links}) {
  const saved = current.resources[group.key];
  const settings = getResourceSettings(config.resources, group.key);
  const services = uniq(group.containers.map(container => container.service));
  return {
    ...toScanState(group.key, {saved, settings, services}),
    projectName: group.projectName,
    environmentName: group.environmentName,
    resourceName: group.resourceName,
    service: services.join(', '),
    serviceLabel:
      services.length === 1 && services[0] === group.resourceName
        ? ''
        : services.join(', '),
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
  return {rows, dockerError, config, current};
}

export async function loadBackupRow(key) {
  const {rows} = await loadBackupRows();
  return rows.find(row => row.key === key) ?? null;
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
    services: uniq(
      containers
        .filter(container => container.project === key)
        .map(container => container.service),
    ),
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
