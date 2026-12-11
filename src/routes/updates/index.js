import {Mutex} from 'es-toolkit';
import {StatusCodes} from 'http-status-codes';
import {z} from 'zod';
import {
  loadTokenStatus,
  loadUpdateRows,
  updateChecker,
} from '../../features/updates/service.js';
import {
  addDismissedTagCheck,
  UPDATE_FILTER_KEYS,
  UPDATE_FILTERS,
} from '../../features/updates/rows.js';
import {DISMISSIBLE_TAG_CHECK_RESULTS} from '../../features/updates/settings-schema.js';
import {
  buildResourceList,
  readResourceListQuery,
} from '../../lib/resource-list.js';
import {
  checkboxField,
  intervalField,
  listField,
  mergeExclusions,
} from '../../lib/settings-fields.js';
import {patchSettings} from '../../lib/settings.js';

const LIST_URL = '/updates';
const LIST_TARGET = 'resource-list';
const PAGE_TEMPLATE = 'pages/updates/index.njk';
const LIST_TEMPLATE = 'pages/updates/list.njk';
const ROW_TEMPLATE = 'pages/updates/row.njk';
const LIST_REFRESH_EVENT = 'updates-refresh';
const MAX_SERVICES = 200;
const MAX_SERVICE_LIST_LENGTH = 4096;
const LOCKED_MESSAGE =
  'Every image of this resource is built locally and cannot be pulled.';
const MISSING_MESSAGE = 'This resource is not running anymore.';
const TAG_CHECK_DISMISSED_MESSAGE = 'Notice dismissed.';
const MAX_IMAGE_LENGTH = 512;
const MAX_TAG_LENGTH = 128;

const resourceKeyField = z.string().trim().min(1).max(512);

const keyBodySchema = z.object({key: resourceKeyField});
const enabledBodySchema = z.object({
  key: resourceKeyField,
  isEnabled: checkboxField,
});
const serviceListField = listField(
  z.array(z.string().max(MAX_SERVICE_LIST_LENGTH)).max(MAX_SERVICES),
);
const imagesBodySchema = z.object({
  key: resourceKeyField,
  services: serviceListField,
  shownServices: serviceListField,
});
const groupBodySchema = z.object({
  projectName: z.string().max(512).default(''),
  environmentName: z.string().max(512).default(''),
  isEnabled: checkboxField,
});
const intervalBodySchema = z.object({
  key: resourceKeyField,
  interval: z.string().max(64).default(''),
});
const tagCheckBodySchema = z.object({
  key: resourceKeyField,
  image: z.string().min(1).max(MAX_IMAGE_LENGTH),
  result: z.enum(DISMISSIBLE_TAG_CHECK_RESULTS),
  tag: z.string().max(MAX_TAG_LENGTH).default(''),
});

const listOptions = {
  filters: UPDATE_FILTERS,
  isEnabled: row => row.isEnabled,
};

function readListQuery(request, reply) {
  const currentUrl = request.headers['hx-current-url'];
  const query =
    request.method === 'GET' || !URL.canParse(currentUrl)
      ? request.query
      : Object.fromEntries(new URL(currentUrl).searchParams);
  return readResourceListQuery(
    {query, cookies: request.cookies},
    reply,
    UPDATE_FILTER_KEYS,
  );
}

async function renderList(request, reply, template = LIST_TEMPLATE) {
  const query = readListQuery(request, reply);
  const [{rows, dockerError}, tokenStatus] = await Promise.all([
    loadUpdateRows(),
    loadTokenStatus(),
  ]);
  return reply.page(template, {
    title: 'Updates',
    listUrl: LIST_URL,
    list: buildResourceList(rows, query, listOptions),
    dockerError,
    ...tokenStatus,
  });
}

async function findRow(key) {
  const {rows} = await loadUpdateRows({key});
  return rows[0] ?? null;
}

function rejectRow(reply, row) {
  const message = row ? LOCKED_MESSAGE : MISSING_MESSAGE;
  reply.toast('error', message);
  return reply.code(StatusCodes.NO_CONTENT).send();
}

function describeToggle(count, isEnabled) {
  const noun = count === 1 ? 'resource' : 'resources';
  return `${isEnabled ? 'Enabled' : 'Disabled'} update checks for ${count} ${noun}.`;
}

function patchResource(key, patch) {
  return patchSettings({updates: {resources: {[key]: patch}}});
}

export default async function updatesRoutes(fastify) {
  const dismissMutex = new Mutex();

  fastify.get('/', async (request, reply) =>
    renderList(
      request,
      reply,
      request.htmxTarget === LIST_TARGET ? LIST_TEMPLATE : PAGE_TEMPLATE,
    ),
  );

  fastify.get(
    '/resources/row',
    {schema: {querystring: keyBodySchema}},
    async (request, reply) => {
      const row = await findRow(request.query.key);
      if (!row?.isChecking) {
        reply.trigger(LIST_REFRESH_EVENT);
      }
      return reply.page(ROW_TEMPLATE, {row});
    },
  );

  fastify.post(
    '/resources/enabled',
    {schema: {body: enabledBodySchema}},
    async (request, reply) => {
      const {key, isEnabled} = request.body;
      const row = await findRow(key);
      reply.trigger(LIST_REFRESH_EVENT);
      if (!row || row.isLocked) {
        return rejectRow(reply, row);
      }
      await patchResource(key, {isEnabled});
      return reply.code(StatusCodes.NO_CONTENT).send();
    },
  );

  fastify.post(
    '/resources/images',
    {schema: {body: imagesBodySchema}},
    async (request, reply) => {
      const {key, services, shownServices} = request.body;
      const row = await findRow(key);
      if (!row || row.isLocked) {
        reply.trigger(LIST_REFRESH_EVENT);
        return rejectRow(reply, row);
      }
      await patchResource(key, {
        excludedServices: mergeExclusions(row.excludedServices, {
          shown: shownServices,
          checked: services.flatMap(group => group.split(',')),
        }),
        onlyServices: null,
      });
      reply.trigger(LIST_REFRESH_EVENT);
      return reply.code(StatusCodes.NO_CONTENT).send();
    },
  );

  fastify.post(
    '/groups/enabled',
    {schema: {body: groupBodySchema}},
    async (request, reply) => {
      const {projectName, environmentName, isEnabled} = request.body;
      const query = readListQuery(request, reply);
      const {rows} = await loadUpdateRows();
      const {groups} = buildResourceList(
        rows,
        {...query, page: 1, size: Math.max(rows.length, 1)},
        listOptions,
      );
      const keys = groups
        .filter(
          group =>
            group.projectName === projectName &&
            group.environmentName === environmentName,
        )
        .flatMap(group => group.rows)
        .filter(row => !row.isLocked)
        .map(row => row.key);
      if (keys.length > 0) {
        await patchSettings({
          updates: {
            resources: Object.fromEntries(keys.map(key => [key, {isEnabled}])),
          },
        });
      }
      reply.toast('success', describeToggle(keys.length, isEnabled));
      return renderList(request, reply);
    },
  );

  fastify.post(
    '/resources/interval',
    {schema: {body: intervalBodySchema}},
    async (request, reply) => {
      const {key} = request.body;
      const parsed = intervalField.safeParse(request.body.interval);
      if (!parsed.success) {
        reply.toast('error', parsed.error.issues[0].message);
        return reply.code(StatusCodes.NO_CONTENT).send();
      }
      const row = await findRow(key);
      if (!row || row.isLocked) {
        return rejectRow(reply, row);
      }
      await patchResource(key, {interval: parsed.data});
      reply.toast('success', `Checks every ${parsed.data}.`);
      return reply.code(StatusCodes.NO_CONTENT).send();
    },
  );

  fastify.post(
    '/resources/tag-checks/dismiss',
    {schema: {body: tagCheckBodySchema}},
    async (request, reply) => {
      const {key, ...tagCheck} = request.body;
      await dismissMutex.acquire();
      try {
        const row = await findRow(key);
        if (!row || row.isLocked) {
          return rejectRow(reply, row);
        }
        await patchResource(key, {
          dismissedTagChecks: addDismissedTagCheck(row, tagCheck),
        });
      } finally {
        dismissMutex.release();
      }
      reply.toast('success', TAG_CHECK_DISMISSED_MESSAGE);
      return reply.page(ROW_TEMPLATE, {row: await findRow(key)});
    },
  );

  fastify.post(
    '/resources/check',
    {schema: {body: keyBodySchema}},
    async (request, reply) => {
      const {key} = request.body;
      const row = await findRow(key);
      if (!row || row.isLocked) {
        return rejectRow(reply, row);
      }
      updateChecker.checkNow(key);
      return reply.page(ROW_TEMPLATE, {row: await findRow(key)});
    },
  );
}
