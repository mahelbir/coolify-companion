import {Mutex, omitBy, partition} from 'es-toolkit';
import {z} from 'zod';
import {createLogger} from '../../lib/logger.js';
import {
  defineOperation,
  refuse,
  refuseInput,
  succeed,
} from '../../lib/operations.js';
import {
  buildResourceList,
  createResourceListInput,
} from '../../lib/resource-list.js';
import {runLimited} from '../../lib/run-limited.js';
import {
  absolutePathField,
  intervalField,
  mergeExclusions,
  resourceKeyField,
} from '../../lib/settings-fields.js';
import {patchSettings} from '../../lib/settings.js';
import {describeError} from './file-walk.js';
import {findReadyPathProblems, normalizeHostPath} from './layout.js';
import {readBackupsSettings} from './runtime.js';
import {
  BACKUP_FILTERS,
  isScanning,
  loadBackupRow,
  loadBackupRows,
  loadBackupsOverview,
  loadLeftoverSnapshots,
  loadResourceScan,
  loadResourceStatus,
  removeLeftoverSnapshots,
  startResourceScan,
  startScan,
  startSnapshot,
} from './service.js';
import {
  getResourceSettings,
  keepCountField,
  keepDaysField,
  listExcludedDatabases,
} from './settings-schema.js';

const MAX_PATH_LENGTH = 4096;
const MAX_DATABASES = 1000;
const BACKUP_SOURCE_SETTINGS = Object.freeze([
  'isCoolifyStagingEnabled',
  'isVolumeScanEnabled',
]);
const MISSING_MESSAGE = 'This resource is no longer running in Coolify.';
const LEFTOVER_UNCERTAIN_MESSAGE =
  'The panel cannot tell which snapshots are leftovers until the resources are scanned without errors. Run a scan, or fix the scan errors above.';
const LIST_OPTIONS = Object.freeze({
  filters: BACKUP_FILTERS,
  isEnabled: row => row.settings.isEnabled,
});

const logger = createLogger('backups');
const settingsMutex = new Mutex();

const emptyInput = z.strictObject({});
const keyInput = z.strictObject({key: resourceKeyField});
const databaseListField = z
  .array(z.string().max(MAX_PATH_LENGTH))
  .max(MAX_DATABASES)
  .default([]);

function saveBackupsSettings(patch, message) {
  return runLimited(settingsMutex, async () => {
    const problems = findReadyPathProblems({
      ...(await readBackupsSettings()),
      ...patch,
    });
    if (problems.length > 0) {
      return refuseInput(problems.join('; '));
    }
    await patchSettings({backups: patch});
    return succeed(message);
  });
}

async function withRunningRow(key, work) {
  const {row, dockerError} = await loadBackupRow(key);
  if (row !== null) {
    return work(row);
  }
  return refuse(
    dockerError === null
      ? MISSING_MESSAGE
      : `Docker is not reachable: ${dockerError}`,
  );
}

function describeResourceSave(unknownDatabases) {
  return unknownDatabases.length === 0
    ? 'Saved.'
    : `Saved without ${unknownDatabases.join(', ')}, which this resource does not have.`;
}

function describeLeftoverError(error) {
  return `Cannot check the leftover snapshots: ${error}`;
}

function toLeftoverOutcome(leftoverRemoval, databasePath) {
  if (leftoverRemoval.isTaskBusy) {
    return refuse('The backups task is busy. Delete again once it is done.');
  }
  if (leftoverRemoval.checkError) {
    return refuse(describeLeftoverError(leftoverRemoval.checkError));
  }
  if (leftoverRemoval.isUncertain) {
    return refuse(LEFTOVER_UNCERTAIN_MESSAGE);
  }
  if (!leftoverRemoval.isLeftover) {
    return refuse(`${databasePath} has no leftover snapshots.`);
  }
  if (leftoverRemoval.holdReason) {
    return refuse(
      `${databasePath} may still be in use (${leftoverRemoval.holdReason}), so its snapshots stay.`,
    );
  }
  if (leftoverRemoval.errors.length > 0) {
    return refuse(leftoverRemoval.errors.join('\n'));
  }
  const deletedCount = leftoverRemoval.deleted.length;
  return succeed(
    `Deleted ${deletedCount} snapshot${deletedCount === 1 ? '' : 's'} of ${databasePath}.`,
  );
}

export const backupsOperations = Object.freeze({
  list: defineOperation({
    name: 'backups_list',
    description:
      'List the Coolify resources with their SQLite databases, snapshot settings and last snapshot. Supports search, a filter and pages.',
    input: createResourceListInput(BACKUP_FILTERS),
    isReadOnly: true,
    run: async query => {
      const {rows, dockerError} = await loadBackupRows();
      return succeed('', {
        list: buildResourceList(rows, query, LIST_OPTIONS),
        dockerError,
      });
    },
  }),

  overviewGet: defineOperation({
    name: 'backups_overview_get',
    description:
      'Read the ready folder, the backup sources, the last run with its errors, whether deletions are held and the state of the SQLite scan.',
    input: emptyInput,
    isReadOnly: true,
    run: async () => succeed('', await loadBackupsOverview()),
  }),

  readyPathSave: defineOperation({
    name: 'backups_ready_path_save',
    description:
      'Set the host folder that holds the staged backups and snapshots for the off-site backup tool.',
    input: z.strictObject({
      readyPath: absolutePathField.transform(normalizeHostPath),
    }),
    run: ({readyPath}) =>
      saveBackupsSettings({readyPath}, 'Ready folder saved.'),
  }),

  sourceSave: defineOperation({
    name: 'backups_source_save',
    description:
      'Turn a backup source on or off: the staging of finished Coolify backups, or the search for SQLite databases in Docker volumes.',
    input: z.strictObject({
      setting: z.enum(BACKUP_SOURCE_SETTINGS),
      isEnabled: z.boolean(),
    }),
    run: ({setting, isEnabled}) =>
      saveBackupsSettings({[setting]: isEnabled}, 'Backup settings saved.'),
  }),

  resourceSave: defineOperation({
    name: 'backups_resource_save',
    description:
      'Save the snapshot settings of one resource. What is left out keeps its value, and so does a database in neither list. A snapshot is deleted once it passes the keep count or the keep days; 0 turns that one limit off, so set both to 0 to keep every snapshot.',
    input: keyInput.extend({
      isEnabled: z.boolean().optional(),
      interval: intervalField.optional(),
      keepCount: keepCountField.optional(),
      keepDays: keepDaysField.optional(),
      includedDatabases: databaseListField,
      excludedDatabases: databaseListField,
    }),
    run: ({key, includedDatabases, excludedDatabases, ...choices}) =>
      withRunningRow(key, ({databases}) => {
        const databasePaths = new Set(databases.map(({path}) => path));
        const [namedDatabases, unknownDatabases] = partition(
          [...includedDatabases, ...excludedDatabases],
          databasePath => databasePaths.has(databasePath),
        );
        return runLimited(settingsMutex, async () => {
          const {resources} = await readBackupsSettings();
          const setting = getResourceSettings(resources, key);
          await patchSettings({
            backups: {
              resources: {
                [key]: {
                  ...omitBy(choices, choice => choice === undefined),
                  ...(namedDatabases.length > 0 && {
                    excludedDatabases: mergeExclusions(
                      listExcludedDatabases(setting, databases),
                      {shown: namedDatabases, checked: includedDatabases},
                    ),
                    onlyServices: null,
                  }),
                },
              },
            },
          });
          return succeed(describeResourceSave(unknownDatabases), {
            hasEnabledChanged:
              (choices.isEnabled ?? setting.isEnabled) !== setting.isEnabled,
          });
        });
      }),
  }),

  snapshotStart: defineOperation({
    name: 'backups_snapshot_start',
    description:
      'Take a snapshot of the SQLite databases of one resource now, in the background.',
    input: keyInput,
    run: ({key}) =>
      withRunningRow(key, async () => {
        const isStarted = startSnapshot(key) !== null;
        return succeed(
          isStarted ? 'Snapshot started.' : 'A snapshot is already on its way.',
          {status: await loadResourceStatus(key)},
        );
      }),
  }),

  snapshotGet: defineOperation({
    name: 'backups_snapshot_get',
    description:
      'Read the last snapshot of one resource and whether one is on its way. An unknown key reads as a resource without a snapshot.',
    input: keyInput,
    isReadOnly: true,
    run: async ({key}) => succeed('', {status: await loadResourceStatus(key)}),
  }),

  resourceScanStart: defineOperation({
    name: 'backups_resource_scan_start',
    description:
      'Search one resource for SQLite databases now, in the background.',
    input: keyInput,
    run: ({key}) =>
      withRunningRow(key, async () => {
        if (startResourceScan(key) !== null) {
          return succeed('Scan started.', {scan: await loadResourceScan(key)});
        }
        return refuse(
          isScanning()
            ? 'A full scan is running and covers this resource.'
            : 'This resource is already being scanned.',
          {scan: await loadResourceScan(key)},
        );
      }),
  }),

  resourceScanGet: defineOperation({
    name: 'backups_resource_scan_get',
    description:
      'Read the SQLite databases found in one resource and whether a scan of it runs. An unknown key reads as a resource that was never scanned.',
    input: keyInput,
    isReadOnly: true,
    run: async ({key}) => succeed('', {scan: await loadResourceScan(key)}),
  }),

  scanStart: defineOperation({
    name: 'backups_scan_start',
    description:
      'Search every resource for SQLite databases now, in the background. The overview shows when it is done.',
    input: emptyInput,
    run: () => {
      const isAlreadyRunning = isScanning();
      startScan();
      return succeed(
        isAlreadyRunning ? 'A scan is already running.' : 'Scan started.',
      );
    },
  }),

  leftoversList: defineOperation({
    name: 'backups_leftovers_list',
    description:
      'List the snapshots of databases that no resource has anymore. One with a hold reason may still be in use and cannot be deleted.',
    input: emptyInput,
    isReadOnly: true,
    run: async () => {
      try {
        const {leftovers, isUncertain} = await loadLeftoverSnapshots();
        return succeed('', {
          leftovers,
          isUncertain,
          uncertainMessage: LEFTOVER_UNCERTAIN_MESSAGE,
        });
      } catch (error) {
        logger.warn({err: error}, 'Cannot list leftover snapshots');
        return refuse(describeLeftoverError(describeError(error)));
      }
    },
  }),

  leftoverDelete: defineOperation({
    name: 'backups_leftover_delete',
    description:
      'Delete every snapshot of one leftover database from the ready folder for good.',
    input: z.strictObject({
      databasePath: z.string().min(1).max(MAX_PATH_LENGTH),
    }),
    run: async ({databasePath}) =>
      toLeftoverOutcome(
        await removeLeftoverSnapshots(databasePath),
        databasePath,
      ),
  }),
});
