import {StatusCodes} from 'http-status-codes';
import {z} from 'zod';
import {
  BACKUP_FILTER_KEYS,
  BACKUP_FILTERS,
  describeRunActivity,
  isScanning,
  loadBackupRow,
  loadBackupRows,
  loadResourceScan,
  loadResourceStatus,
  startResourceScan,
  startScan,
  startSnapshot,
} from '../../features/backups/service.js';
import {
  findReadyPathProblems,
  normalizeHostPath,
} from '../../features/backups/layout.js';
import {
  backupsDeps,
  readBackupsSettings,
  readBackupsState,
} from '../../features/backups/runtime.js';
import {
  isDatabaseExcluded,
  MAX_KEEP,
} from '../../features/backups/settings-schema.js';
import {
  buildResourceList,
  readResourceListQuery,
} from '../../lib/resource-list.js';
import {
  absolutePathField,
  checkboxField,
  intervalField,
  listField,
} from '../../lib/settings-fields.js';
import {patchSettings} from '../../lib/settings.js';

const PAGE = 'pages/backups/index.njk';
const LIST = 'pages/backups/list.njk';
const OVERVIEW = 'pages/backups/overview.njk';
const SCAN_STATUS = 'pages/backups/scan-status.njk';
const ROW = 'pages/backups/row.njk';
const SNAPSHOT_STATUS = 'pages/backups/snapshot-status.njk';
const RESOURCE_SCAN = 'pages/backups/databases.njk';
const LIST_TARGET = 'resource-list';
const LIST_REFRESH_EVENT = 'backups-refresh';
const MAX_KEY_LENGTH = 512;
const MAX_PATH_LENGTH = 4096;
const MAX_DATABASES = 1000;
const MISSING_MESSAGE = 'This resource is no longer running in Coolify.';

const keyField = z
  .string()
  .min(1)
  .max(MAX_KEY_LENGTH)
  .regex(/^[^/]+$/);

const settingsBodySchema = z
  .object({
    isCoolifyStagingEnabled: checkboxField,
    isVolumeScanEnabled: checkboxField,
    readyPath: absolutePathField.transform(normalizeHostPath),
    coolifyBackupsPath: z.string().trim().optional(),
  })
  .superRefine((body, context) => {
    if (
      body.isCoolifyStagingEnabled &&
      !absolutePathField.safeParse(body.coolifyBackupsPath ?? '').success
    ) {
      context.addIssue({
        code: 'custom',
        path: ['coolifyBackupsPath'],
        message: 'The Coolify backups folder must be an absolute path',
      });
      return;
    }
    for (const message of findReadyPathProblems(body)) {
      context.addIssue({code: 'custom', path: ['readyPath'], message});
    }
  })
  .transform(({coolifyBackupsPath, ...body}) =>
    body.isCoolifyStagingEnabled
      ? {...body, coolifyBackupsPath: normalizeHostPath(coolifyBackupsPath)}
      : body,
  );

const resourceBodySchema = z.object({
  key: keyField,
  isEnabled: checkboxField,
  interval: intervalField,
  keepCount: z.coerce.number().int().min(0).max(MAX_KEEP),
  keepDays: z.coerce.number().int().min(0).max(MAX_KEEP),
  hasDatabaseChoice: checkboxField,
  databases: listField(
    z.array(z.string().max(MAX_PATH_LENGTH)).max(MAX_DATABASES),
  ),
});

const keyBodySchema = z.object({key: keyField});

function describeOverview(backups) {
  return {
    backups,
    isHeld: backups.holdUntil !== null && backupsDeps.now() < backups.holdUntil,
    isScanning: isScanning(),
    run: describeRunActivity(backups),
  };
}

function toExcludedDatabases(row, {hasDatabaseChoice, databases}) {
  if (!hasDatabaseChoice) {
    return row.settings.excludedDatabases;
  }
  const included = new Set(databases);
  return row.databases
    .map(database => database.path)
    .filter(databasePath => !included.has(databasePath));
}

function rejectMissing(reply) {
  reply.toast('error', MISSING_MESSAGE);
  return reply.code(StatusCodes.NO_CONTENT).send();
}

async function getOverview() {
  return describeOverview(await readBackupsState());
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

export default async function backupsRoutes(fastify) {
  fastify.get('/', async (request, reply) => {
    const data = await renderList(request, reply);
    if (request.htmxTarget === LIST_TARGET) {
      return reply.viewAsync(LIST, data);
    }
    return reply.page(PAGE, {title: 'Backups', ...data});
  });

  fastify.post(
    '/settings',
    {schema: {body: settingsBodySchema}},
    async (request, reply) => {
      await patchSettings({backups: request.body});
      const [config, overview] = await Promise.all([
        readBackupsSettings(),
        getOverview(),
      ]);
      reply.toast('success', 'Backup settings saved.');
      return reply.viewAsync(OVERVIEW, {config, ...overview});
    },
  );

  fastify.post(
    '/resources',
    {schema: {body: resourceBodySchema}},
    async (request, reply) => {
      const {key, hasDatabaseChoice, databases, ...choices} = request.body;
      const row = await loadBackupRow(key);
      if (row === null) {
        return rejectMissing(reply);
      }
      const excludedDatabases = toExcludedDatabases(row, {
        hasDatabaseChoice,
        databases,
      });
      const patch = {
        ...choices,
        excludedDatabases,
        ...(hasDatabaseChoice && {onlyServices: null}),
      };
      await patchSettings({backups: {resources: {[key]: patch}}});
      reply.toast('success', 'Saved.');
      const settings = {...row.settings, ...patch};
      return reply.viewAsync(ROW, {
        row: {
          ...row,
          settings,
          databases: row.databases.map(database => ({
            ...database,
            isIncluded: !isDatabaseExcluded(settings, database),
          })),
        },
      });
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
