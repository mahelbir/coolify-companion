import {StatusCodes} from 'http-status-codes';
import {z} from 'zod';
import {
  BACKUP_FILTER_KEYS,
  BACKUP_FILTERS,
  describeRunActivity,
  isScanning,
  loadBackupRow,
  loadBackupRows,
  loadServiceScan,
  loadServiceStatus,
  startScan,
  startServiceScan,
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
import {MAX_KEEP} from '../../features/backups/settings-schema.js';
import {
  buildResourceList,
  readResourceListQuery,
} from '../../lib/resource-list.js';
import {
  absolutePathField,
  checkboxField,
  intervalField,
} from '../../lib/settings-fields.js';
import {patchSettings} from '../../lib/settings.js';

const PAGE = 'pages/backups/index.njk';
const LIST = 'pages/backups/list.njk';
const OVERVIEW = 'pages/backups/overview.njk';
const SCAN_STATUS = 'pages/backups/scan-status.njk';
const ROW = 'pages/backups/row.njk';
const SNAPSHOT_STATUS = 'pages/backups/snapshot-status.njk';
const SERVICE_SCAN = 'pages/backups/databases.njk';
const LIST_TARGET = 'resource-list';
const LIST_REFRESH_EVENT = 'backups-refresh';
const MAX_KEY_LENGTH = 512;
const MISSING_MESSAGE = 'This service is no longer running in Coolify.';

const keyField = z
  .string()
  .min(3)
  .max(MAX_KEY_LENGTH)
  .regex(/^[^/]+\/[^/]+$/);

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

const serviceBodySchema = z.object({
  key: keyField,
  isEnabled: checkboxField,
  interval: intervalField,
  keepCount: z.coerce.number().int().min(0).max(MAX_KEEP),
  keepDays: z.coerce.number().int().min(0).max(MAX_KEEP),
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
    '/services',
    {schema: {body: serviceBodySchema}},
    async (request, reply) => {
      const {key, ...service} = request.body;
      const row = await loadBackupRow(key);
      if (row === null) {
        return rejectMissing(reply);
      }
      await patchSettings({backups: {services: {[key]: service}}});
      reply.toast('success', 'Saved.');
      return reply.viewAsync(ROW, {row: {...row, settings: service}});
    },
  );

  fastify.post(
    '/services/snapshot',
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
        status: await loadServiceStatus(key),
      });
    },
  );

  fastify.post(
    '/services/scan',
    {schema: {body: keyBodySchema}},
    async (request, reply) => {
      const {key} = request.body;
      if ((await loadBackupRow(key)) === null) {
        return rejectMissing(reply);
      }
      const isStarted = startServiceScan(key) !== null;
      if (isStarted) {
        reply.toast('success', 'Scan started.');
      } else {
        reply.toast(
          'error',
          isScanning()
            ? 'A full scan is running and covers this service.'
            : 'This service is already being scanned.',
        );
      }
      return reply.viewAsync(SERVICE_SCAN, {scan: await loadServiceScan(key)});
    },
  );

  fastify.get(
    '/services/scan',
    {schema: {querystring: keyBodySchema}},
    async (request, reply) =>
      reply.viewAsync(SERVICE_SCAN, {
        scan: await loadServiceScan(request.query.key),
      }),
  );

  fastify.get(
    '/services/status',
    {schema: {querystring: keyBodySchema}},
    async (request, reply) =>
      reply.viewAsync(SNAPSHOT_STATUS, {
        status: await loadServiceStatus(request.query.key),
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
