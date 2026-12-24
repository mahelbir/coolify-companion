import {backupsOperations} from '../../features/backups/operations.js';
import {
  postOperation,
  readFormCheckbox,
  readFormChoices,
  readOperation,
  sendEmpty,
} from '../../lib/operation-routes.js';
import {OutcomeStatus} from '../../lib/operations.js';
import {readResourceListQuery} from '../../lib/resource-list-query.js';

const PAGE = 'pages/backups/index.njk';
const LIST = 'pages/backups/list.njk';
const OVERVIEW = 'pages/backups/overview.njk';
const SCAN_STATUS = 'pages/backups/scan-status.njk';
const SNAPSHOT_STATUS = 'pages/backups/snapshot-status.njk';
const RESOURCE_SCAN = 'pages/backups/databases.njk';
const LEFTOVERS = 'pages/backups/leftovers.njk';
const LIST_TARGET = 'resource-list';
const LIST_REFRESH_EVENT = 'backups-refresh';
const OVERVIEW_REFRESH_EVENT = 'backups-overview-refresh';

function readList(request, reply) {
  return readOperation(
    backupsOperations.list,
    readResourceListQuery(request, reply, backupsOperations.list.input),
  );
}

async function readLeftovers() {
  const {details} = await backupsOperations.leftoversList.execute();
  return {leftovers: [], ...details};
}

async function renderOverview(reply) {
  return reply.viewAsync(
    OVERVIEW,
    await readOperation(backupsOperations.overviewGet),
  );
}

async function renderScanStatus(reply) {
  const overview = await readOperation(backupsOperations.overviewGet);
  if (!overview.isScanning) {
    reply.trigger(LIST_REFRESH_EVENT);
  }
  return reply.viewAsync(SCAN_STATUS, overview);
}

async function renderLeftovers(reply) {
  return reply.viewAsync(LEFTOVERS, await readLeftovers());
}

export default async function backupsRoutes(fastify) {
  fastify.get('/', async (request, reply) => {
    if (request.htmxTarget === LIST_TARGET) {
      return reply.viewAsync(LIST, await readList(request, reply));
    }
    const [listContext, overview, leftoverContext] = await Promise.all([
      readList(request, reply),
      readOperation(backupsOperations.overviewGet),
      readLeftovers(),
    ]);
    return reply.page(PAGE, {
      title: 'Backups',
      ...listContext,
      ...overview,
      ...leftoverContext,
    });
  });

  fastify.get('/leftovers', async (request, reply) => renderLeftovers(reply));

  postOperation(
    fastify,
    '/leftovers/delete',
    backupsOperations.leftoverDelete,
    {
      respond: context =>
        context.outcome.status === OutcomeStatus.INVALID
          ? sendEmpty(context)
          : renderLeftovers(context.reply),
    },
  );

  fastify.get('/overview', async (request, reply) => renderOverview(reply));

  postOperation(
    fastify,
    '/settings/ready-path',
    backupsOperations.readyPathSave,
    {
      respond: context =>
        context.outcome.status === OutcomeStatus.SUCCESS
          ? renderOverview(context.reply)
          : sendEmpty(context),
    },
  );

  postOperation(fastify, '/settings/sources', backupsOperations.sourceSave, {
    toInput: ({setting, isEnabled}) => ({
      setting,
      isEnabled: readFormCheckbox(isEnabled),
    }),
    respond: context => {
      if (context.outcome.status !== OutcomeStatus.SUCCESS) {
        context.reply.trigger(OVERVIEW_REFRESH_EVENT);
      }
      return sendEmpty(context);
    },
  });

  postOperation(fastify, '/resources', backupsOperations.resourceSave, {
    toInput: form => {
      const [includedDatabases, excludedDatabases] = readFormChoices(
        form.shownDatabases,
        form.databases,
      );
      return {
        key: form.key,
        isEnabled: readFormCheckbox(form.isEnabled),
        interval: form.interval,
        keepCount: Number(form.keepCount),
        keepDays: Number(form.keepDays),
        includedDatabases,
        excludedDatabases,
      };
    },
    respond: context => {
      const {reply, outcome} = context;
      if (
        outcome.status === OutcomeStatus.REFUSED ||
        outcome.details.hasEnabledChanged
      ) {
        reply.trigger(LIST_REFRESH_EVENT);
      }
      return sendEmpty(context);
    },
  });

  postOperation(
    fastify,
    '/resources/snapshot',
    backupsOperations.snapshotStart,
    {
      respond: context =>
        context.outcome.details.status
          ? context.reply.viewAsync(SNAPSHOT_STATUS, context.outcome.details)
          : sendEmpty(context),
    },
  );

  fastify.get('/resources/status', async (request, reply) =>
    reply.viewAsync(
      SNAPSHOT_STATUS,
      await readOperation(backupsOperations.snapshotGet, {
        key: request.query.key,
      }),
    ),
  );

  postOperation(
    fastify,
    '/resources/scan',
    backupsOperations.resourceScanStart,
    {
      respond: context =>
        context.outcome.details.scan
          ? context.reply.viewAsync(RESOURCE_SCAN, context.outcome.details)
          : sendEmpty(context),
    },
  );

  fastify.get('/resources/scan', async (request, reply) =>
    reply.viewAsync(
      RESOURCE_SCAN,
      await readOperation(backupsOperations.resourceScanGet, {
        key: request.query.key,
      }),
    ),
  );

  postOperation(fastify, '/scan', backupsOperations.scanStart, {
    respond: ({reply}) => renderScanStatus(reply),
  });

  fastify.get('/scan', async (request, reply) => renderScanStatus(reply));
}
