import {pick} from 'es-toolkit';
import {StatusCodes} from 'http-status-codes';
import {updatesOperations} from '../../features/updates/operations.js';
import {
  postOperation,
  readFormCheckbox,
  readFormChoices,
  readFormList,
  readOperation,
  sendEmpty,
} from '../../lib/operation-routes.js';
import {OutcomeStatus} from '../../lib/operations.js';
import {readResourceListQuery} from '../../lib/resource-list-query.js';

const LIST_URL = '/updates';
const LIST_TARGET = 'resource-list';
const PAGE_TEMPLATE = 'pages/updates/index.njk';
const LIST_TEMPLATE = 'pages/updates/list.njk';
const ROW_TEMPLATE = 'pages/updates/row.njk';
const LIST_REFRESH_EVENT = 'updates-refresh';

function readListQuery(request, reply) {
  const currentUrl = request.headers['hx-current-url'];
  const query =
    request.method === 'GET' || !URL.canParse(currentUrl)
      ? request.query
      : Object.fromEntries(new URL(currentUrl).searchParams);
  return readResourceListQuery(
    {query, cookies: request.cookies},
    reply,
    updatesOperations.list.input,
  );
}

async function renderList(request, reply, template = LIST_TEMPLATE) {
  return reply.page(template, {
    title: 'Updates',
    listUrl: LIST_URL,
    ...(await readOperation(
      updatesOperations.list,
      readListQuery(request, reply),
    )),
  });
}

function sendRefresh(context) {
  context.reply.trigger(LIST_REFRESH_EVENT);
  return sendEmpty(context);
}

function sendRow(context) {
  const {reply, outcome} = context;
  return outcome.status === OutcomeStatus.SUCCESS
    ? reply.page(ROW_TEMPLATE, outcome.details)
    : sendEmpty(context);
}

export default async function updatesRoutes(fastify) {
  fastify.get('/', async (request, reply) =>
    renderList(
      request,
      reply,
      request.htmxTarget === LIST_TARGET ? LIST_TEMPLATE : PAGE_TEMPLATE,
    ),
  );

  fastify.get('/resources/row', async (request, reply) => {
    const {row} = await readOperation(updatesOperations.resourceGet, {
      key: request.query.key,
    });
    if (!row?.isChecking) {
      reply.trigger(LIST_REFRESH_EVENT);
    }
    return reply.page(ROW_TEMPLATE, {row});
  });

  postOperation(
    fastify,
    '/resources/enabled',
    updatesOperations.resourceEnabledSave,
    {
      toInput: ({key, isEnabled}) => ({
        key,
        isEnabled: readFormCheckbox(isEnabled),
      }),
      respond: sendRefresh,
    },
  );

  postOperation(
    fastify,
    '/resources/images',
    updatesOperations.resourceImagesSave,
    {
      toInput: ({key, services, shownServices}) => {
        const [includedServices, excludedServices] = readFormChoices(
          shownServices,
          readFormList(services).flatMap(group => group.split(',')),
        );
        return {key, includedServices, excludedServices};
      },
      respond: sendRefresh,
    },
  );

  postOperation(
    fastify,
    '/resources/interval',
    updatesOperations.resourceIntervalSave,
    {respond: ({reply}) => reply.code(StatusCodes.NO_CONTENT).send()},
  );

  postOperation(
    fastify,
    '/resources/tag-checks/dismiss',
    updatesOperations.tagCheckDismiss,
    {respond: sendRow},
  );

  postOperation(fastify, '/resources/check', updatesOperations.checkStart, {
    respond: sendRow,
  });

  postOperation(
    fastify,
    '/groups/enabled',
    updatesOperations.groupEnabledSave,
    {
      toInput: ({projectName, environmentName, isEnabled}, request, reply) => ({
        ...pick(readListQuery(request, reply), ['q', 'filter']),
        projectName,
        environmentName,
        isEnabled: readFormCheckbox(isEnabled),
      }),
      respond: ({request, reply}) => renderList(request, reply),
    },
  );
}
