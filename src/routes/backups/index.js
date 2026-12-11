import {StatusCodes} from 'http-status-codes';
import ms from 'ms';
import {z} from 'zod';
import {QUIET_PERIOD_MS} from '../../features/backups/coolify-staging.js';
import {HOLD_MS, MAX_RUN_GAP_MS} from '../../features/backups/hold.js';
import {
  BACKUP_FILTER_KEYS,
  BACKUP_FILTERS,
  describeRunActivity,
  isScanning,
  loadBackupRow,
  loadBackupRows,
  loadLeftoverSnapshots,
  loadResourceScan,
  loadResourceStatus,
  removeLeftoverSnapshots,
  startResourceScan,
  startScan,
  startSnapshot,
} from '../../features/backups/service.js';
import {
  COOLIFY_BACKUPS_PATH,
  findReadyPathProblems,
  normalizeHostPath,
} from '../../features/backups/layout.js';
import {
  backupsDeps,
  readBackupsSettings,
  readBackupsState,
} from '../../features/backups/runtime.js';
import {MAX_KEEP} from '../../features/backups/settings-schema.js';
import {
  buildResourceList,
  readResourceListQuery,
} from '../../lib/resource-list.js';
import {
  absolutePathField,
  checkboxField,
  intervalField,
  listField,
  mergeExclusions,
} from '../../lib/settings-fields.js';
import {patchSettings} from '../../lib/settings.js';

const PAGE = 'pages/backups/index.njk';
const LIST = 'pages/backups/list.njk';
const OVERVIEW = 'pages/backups/overview.njk';
const HOLD_DURATION = ms(HOLD_MS, {long: true});
const RUN_GAP_DURATION = ms(MAX_RUN_GAP_MS, {long: true});
const QUIET_PERIOD_DURATION = ms(QUIET_PERIOD_MS, {long: true});
const SCAN_STATUS = 'pages/backups/scan-status.njk';
const SNAPSHOT_STATUS = 'pages/backups/snapshot-status.njk';
const RESOURCE_SCAN = 'pages/backups/databases.njk';
const LEFTOVERS = 'pages/backups/leftovers.njk';
const LIST_TARGET = 'resource-list';
const LIST_REFRESH_EVENT = 'backups-refresh';
const MAX_KEY_LENGTH = 512;
const MAX_PATH_LENGTH = 4096;
const MAX_DATABASES = 1000;
const OVERVIEW_REFRESH_EVENT = 'backups-overview-refresh';
const BACKUP_SOURCE_SETTINGS = Object.freeze([
  'isCoolifyStagingEnabled',
  'isVolumeScanEnabled',
]);
const READY_PATH_SAVED_MESSAGE = 'Ready folder saved.';
const SOURCES_SAVED_MESSAGE = 'Backup settings saved.';
const MISSING_MESSAGE = 'This resource is no longer running in Coolify.';
const LEFTOVER_UNCERTAIN_MESSAGE =
  'The panel cannot tell which snapshots are leftovers until the resources are scanned without errors. Run a scan, or fix the scan errors above.';

const keyField = z
  .string()
  .min(1)
  .max(MAX_KEY_LENGTH)
  .regex(/^[^/]+$/);

const readyPathBodySchema = z.object({
  readyPath: absolutePathField.transform(normalizeHostPath),
});

const sourceBodySchema = z.object({
  setting: z.enum(BACKUP_SOURCE_SETTINGS),
  isEnabled: checkboxField,
});

const databaseListField = listField(
  z.array(z.string().max(MAX_PATH_LENGTH)).max(MAX_DATABASES),
);

const resourceBodySchema = z.object({
  key: keyField,
  isEnabled: checkboxField,
  interval: intervalField,
  keepCount: z.coerce.number().int().min(0).max(MAX_KEEP),
  keepDays: z.coerce.number().int().min(0).max(MAX_KEEP),
  shownDatabases: databaseListField,
  databases: databaseListField,
});

const keyBodySchema = z.object({key: keyField});

const leftoverBodySchema = z.object({
  databasePath: z.string().min(1).max(MAX_PATH_LENGTH),
});

function describeOverview(backups) {
  return {
    backups,
    holdDuration: HOLD_DURATION,
    runGapDuration: RUN_GAP_DURATION,
    quietPeriodDuration: QUIET_PERIOD_DURATION,
    coolifyBackupsPath: COOLIFY_BACKUPS_PATH,
    isHeld: backups.holdUntil !== null && backupsDeps.now() < backups.holdUntil,
    isScanning: isScanning(),
    run: describeRunActivity(backups),
  };
}

function rejectMissing(reply) {
  reply.toast('error', MISSING_MESSAGE);
  return reply.code(StatusCodes.NO_CONTENT).send();
}

function rejectSettings(reply, problems) {
  reply.toast('error', problems.join('; '));
  return reply.code(StatusCodes.BAD_REQUEST).send();
}

async function getOverview() {
  return describeOverview(await readBackupsState());
}

async function renderOverview(reply) {
  const [config, overview] = await Promise.all([
    readBackupsSettings(),
    getOverview(),
  ]);
  return reply.viewAsync(OVERVIEW, {config, ...overview});
}

async function renderScanStatus(reply) {
  const overview = await getOverview();
  if (!overview.isScanning) {
    reply.trigger(LIST_REFRESH_EVENT);
  }
  return reply.viewAsync(SCAN_STATUS, overview);
}

async function renderList(request, reply) {
  const query = readResourceListQuery(request, reply, BACKUP_FILTER_KEYS);
  const {rows, dockerError, config, current} = await loadBackupRows();
  const list = buildResourceList(rows, query, {
    filters: BACKUP_FILTERS,
    isEnabled: row => row.settings.isEnabled,
  });
  return {list, dockerError, config, ...describeOverview(current)};
}

async function loadLeftoverContext(request) {
  const leftoverContext = {
    leftovers: [],
    isUncertain: false,
    uncertainMessage: LEFTOVER_UNCERTAIN_MESSAGE,
  };
  try {
    const {leftovers, isUncertain} = await loadLeftoverSnapshots();
    return {...leftoverContext, leftovers, isUncertain};
  } catch (error) {
    request.log.warn({err: error}, 'Cannot list leftover snapshots');
    return leftoverContext;
  }
}

async function renderLeftovers(request, reply) {
  return reply.viewAsync(LEFTOVERS, await loadLeftoverContext(request));
}

function describeLeftoverRemoval(leftoverRemoval, databasePath) {
  if (leftoverRemoval.isTaskBusy) {
    return ['error', 'The backups task is busy. Delete again once it is done.'];
  }
  if (leftoverRemoval.checkError) {
    return [
      'error',
      `Cannot check the leftover snapshots: ${leftoverRemoval.checkError}`,
    ];
  }
  if (leftoverRemoval.isUncertain) {
    return ['error', LEFTOVER_UNCERTAIN_MESSAGE];
  }
  if (!leftoverRemoval.isLeftover) {
    return ['error', `${databasePath} has no leftover snapshots.`];
  }
  if (leftoverRemoval.holdReason) {
    return [
      'error',
      `${databasePath} may still be in use (${leftoverRemoval.holdReason}), so its snapshots stay.`,
    ];
  }
  if (leftoverRemoval.errors.length > 0) {
    return ['error', leftoverRemoval.errors.join('\n')];
  }
  const deletedCount = leftoverRemoval.deleted.length;
  return [
    'success',
    `Deleted ${deletedCount} snapshot${deletedCount === 1 ? '' : 's'} of ${databasePath}.`,
  ];
}

export default async function backupsRoutes(fastify) {
  fastify.get('/', async (request, reply) => {
    if (request.htmxTarget === LIST_TARGET) {
      return reply.viewAsync(LIST, await renderList(request, reply));
    }
    const [listContext, leftoverContext] = await Promise.all([
      renderList(request, reply),
      loadLeftoverContext(request),
    ]);
    return reply.page(PAGE, {
      title: 'Backups',
      ...listContext,
      ...leftoverContext,
    });
  });

  fastify.get('/leftovers', async (request, reply) =>
    renderLeftovers(request, reply),
  );

  fastify.post(
    '/leftovers/delete',
    {schema: {body: leftoverBodySchema}},
    async (request, reply) => {
      const {databasePath} = request.body;
      const leftoverRemoval = await removeLeftoverSnapshots(databasePath);
      reply.toast(...describeLeftoverRemoval(leftoverRemoval, databasePath));
      return renderLeftovers(request, reply);
    },
  );

  fastify.get('/overview', async (_request, reply) => renderOverview(reply));

  fastify.post(
    '/settings/ready-path',
    {schema: {body: readyPathBodySchema}},
    async (request, reply) => {
      const config = {...(await readBackupsSettings()), ...request.body};
      const problems = findReadyPathProblems(config);
      if (problems.length > 0) {
        return rejectSettings(reply, problems);
      }
      await patchSettings({backups: request.body});
      reply.toast('success', READY_PATH_SAVED_MESSAGE);
      return renderOverview(reply);
    },
  );

  fastify.post(
    '/settings/sources',
    {schema: {body: sourceBodySchema}},
    async (request, reply) => {
      const {setting, isEnabled} = request.body;
      const config = {...(await readBackupsSettings()), [setting]: isEnabled};
      const problems = findReadyPathProblems(config);
      if (problems.length > 0) {
        reply.trigger(OVERVIEW_REFRESH_EVENT);
        return rejectSettings(reply, problems);
      }
      await patchSettings({backups: {[setting]: isEnabled}});
      reply.toast('success', SOURCES_SAVED_MESSAGE);
      return reply.code(StatusCodes.NO_CONTENT).send();
    },
  );

  fastify.post(
    '/resources',
    {schema: {body: resourceBodySchema}},
    async (request, reply) => {
      const {key, shownDatabases, databases, ...choices} = request.body;
      const row = await loadBackupRow(key);
      if (row === null) {
        reply.trigger(LIST_REFRESH_EVENT);
        return rejectMissing(reply);
      }
      const excludedDatabases = mergeExclusions(
        row.settings.excludedDatabases,
        {shown: shownDatabases, checked: databases},
      );
      await patchSettings({
        backups: {
          resources: {
            [key]: {
              ...choices,
              excludedDatabases,
              ...(shownDatabases.length > 0 && {onlyServices: null}),
            },
          },
        },
      });
      if (choices.isEnabled !== row.settings.isEnabled) {
        reply.trigger(LIST_REFRESH_EVENT);
      }
      reply.toast('success', 'Saved.');
      return reply.code(StatusCodes.NO_CONTENT).send();
    },
  );

  fastify.post(
    '/resources/snapshot',
    {schema: {body: keyBodySchema}},
    async (request, reply) => {
      const {key} = request.body;
      if ((await loadBackupRow(key)) === null) {
        return rejectMissing(reply);
      }
      const isStarted = startSnapshot(key) !== null;
      reply.toast(
        'success',
        isStarted ? 'Snapshot started.' : 'A snapshot is already on its way.',
      );
      return reply.viewAsync(SNAPSHOT_STATUS, {
        status: await loadResourceStatus(key),
      });
    },
  );

  fastify.post(
    '/resources/scan',
    {schema: {body: keyBodySchema}},
    async (request, reply) => {
      const {key} = request.body;
      if ((await loadBackupRow(key)) === null) {
        return rejectMissing(reply);
      }
      const isStarted = startResourceScan(key) !== null;
      if (isStarted) {
        reply.toast('success', 'Scan started.');
      } else {
        reply.toast(
          'error',
          isScanning()
            ? 'A full scan is running and covers this resource.'
            : 'This resource is already being scanned.',
        );
      }
      return reply.viewAsync(RESOURCE_SCAN, {
        scan: await loadResourceScan(key),
      });
    },
  );

  fastify.get(
    '/resources/scan',
    {schema: {querystring: keyBodySchema}},
    async (request, reply) =>
      reply.viewAsync(RESOURCE_SCAN, {
        scan: await loadResourceScan(request.query.key),
      }),
  );

  fastify.get(
    '/resources/status',
    {schema: {querystring: keyBodySchema}},
    async (request, reply) =>
      reply.viewAsync(SNAPSHOT_STATUS, {
        status: await loadResourceStatus(request.query.key),
      }),
  );

  fastify.post('/scan', async (request, reply) => {
    const isAlreadyRunning = isScanning();
    startScan();
    reply.toast(
      'success',
      isAlreadyRunning ? 'A scan is already running.' : 'Scan started.',
    );
    return renderScanStatus(reply);
  });

  fastify.get('/scan', async (request, reply) => renderScanStatus(reply));
}
