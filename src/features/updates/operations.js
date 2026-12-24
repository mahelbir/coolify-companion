import {difference, Mutex} from 'es-toolkit';
import {z} from 'zod';
import {
  defineOperation,
  OutcomeStatus,
  refuse,
  succeed,
} from '../../lib/operations.js';
import {
  buildResourceList,
  createResourceListInput,
} from '../../lib/resource-list.js';
import {runLimited} from '../../lib/run-limited.js';
import {
  intervalField,
  mergeExclusions,
  resourceKeyField,
} from '../../lib/settings-fields.js';
import {addDismissedTagCheck, UPDATE_FILTERS} from './rows.js';
import {
  loadTokenStatus,
  loadUpdateRows,
  patchUpdateResources,
  readUpdateSettings,
  updateChecker,
} from './service.js';
import {
  DISMISSIBLE_TAG_CHECK_RESULTS,
  listExcludedServices,
} from './settings-schema.js';

const MAX_SERVICES = 200;
const MAX_NAME_LENGTH = 512;
const MAX_IMAGE_LENGTH = 512;
const MAX_TAG_LENGTH = 128;
const LOCKED_MESSAGE =
  'Every image of this resource is built locally and cannot be pulled.';
const MISSING_MESSAGE = 'This resource is not running anymore.';
const LIST_OPTIONS = Object.freeze({
  filters: UPDATE_FILTERS,
  isEnabled: row => row.isEnabled,
});

const listInput = createResourceListInput(UPDATE_FILTERS);
const keyInput = z.strictObject({key: resourceKeyField});
const groupNameField = z.string().max(MAX_NAME_LENGTH).default('');
const serviceListField = z
  .array(z.string().max(MAX_NAME_LENGTH))
  .max(MAX_SERVICES)
  .default([]);

function describeEnabledCount(count, isEnabled) {
  const noun = count === 1 ? 'resource' : 'resources';
  return `${isEnabled ? 'Enabled' : 'Disabled'} update checks for ${count} ${noun}.`;
}

export function createUpdatesOperations(service) {
  const settingsMutex = new Mutex();

  async function findRow(key) {
    const {rows, dockerError} = await service.loadUpdateRows({key});
    return {row: rows[0] ?? null, dockerError};
  }

  async function withUnlockedRow(key, work) {
    const {row, dockerError} = await findRow(key);
    if (!row) {
      return refuse(dockerError ?? MISSING_MESSAGE);
    }
    return row.isLocked ? refuse(LOCKED_MESSAGE) : work(row);
  }

  function saveChoices(key, message, toPatch) {
    return runLimited(settingsMutex, async () => {
      const setting = await service.readUpdateSettings(key);
      await service.patchUpdateResources({[key]: toPatch(setting)});
      return succeed(message);
    });
  }

  async function attachRow(key, outcome) {
    return outcome.status === OutcomeStatus.SUCCESS
      ? {...outcome, details: await findRow(key)}
      : outcome;
  }

  return Object.freeze({
    list: defineOperation({
      name: 'updates_list',
      description:
        'List the running Coolify resources with their images, check interval, last check result and newer version tags. Supports search, a filter and pages.',
      input: listInput,
      isReadOnly: true,
      run: async query => {
        const [{rows, dockerError}, tokenStatus] = await Promise.all([
          service.loadUpdateRows(),
          service.loadTokenStatus(),
        ]);
        return succeed('', {
          list: buildResourceList(rows, query, LIST_OPTIONS),
          dockerError,
          ...tokenStatus,
        });
      },
    }),

    resourceGet: defineOperation({
      name: 'updates_resource_get',
      description:
        'Read one resource of the update list by its key, such as to follow a check that runs. The row is null when the resource does not run or Docker does not answer. Checks are paused while there is a token error.',
      input: keyInput,
      isReadOnly: true,
      run: async ({key}) => {
        const [found, tokenStatus] = await Promise.all([
          findRow(key),
          service.loadTokenStatus(),
        ]);
        return succeed('', {...found, ...tokenStatus});
      },
    }),

    resourceEnabledSave: defineOperation({
      name: 'updates_resource_enabled_save',
      description:
        'Turn the scheduled update checks of one resource on or off. While they are on, a newer image is deployed without asking.',
      input: keyInput.extend({isEnabled: z.boolean()}),
      run: ({key, isEnabled}) =>
        withUnlockedRow(key, async () => {
          await service.patchUpdateResources({[key]: {isEnabled}});
          return succeed();
        }),
    }),

    resourceImagesSave: defineOperation({
      name: 'updates_resource_images_save',
      description:
        'Choose which images of a resource are checked, named by their services. A service in neither list keeps its choice; an unknown one is refused and nothing is saved.',
      input: keyInput.extend({
        includedServices: serviceListField,
        excludedServices: serviceListField,
      }),
      run: ({key, includedServices, excludedServices}) =>
        withUnlockedRow(key, row => {
          const services = row.images.flatMap(image => image.services);
          const namedServices = [...includedServices, ...excludedServices];
          const unknownServices = difference(namedServices, services);
          if (unknownServices.length > 0) {
            return refuse(
              `This resource has no service named ${unknownServices.join(', ')}.`,
            );
          }
          return saveChoices(key, '', setting => ({
            excludedServices: mergeExclusions(
              listExcludedServices(setting, services),
              {shown: namedServices, checked: includedServices},
            ),
            onlyServices: null,
          }));
        }),
    }),

    resourceIntervalSave: defineOperation({
      name: 'updates_resource_interval_save',
      description: 'Set how often the images of one resource are checked.',
      input: keyInput.extend({interval: intervalField}),
      run: ({key, interval}) =>
        withUnlockedRow(key, async () => {
          await service.patchUpdateResources({[key]: {interval}});
          return succeed(`Checks every ${interval}.`);
        }),
    }),

    groupEnabledSave: defineOperation({
      name: 'updates_group_enabled_save',
      description:
        'Turn the scheduled update checks on or off for every resource of one project and environment that matches the search and filter. While they are on, a newer image is deployed without asking.',
      input: listInput.pick({q: true, filter: true}).extend({
        projectName: groupNameField,
        environmentName: groupNameField,
        isEnabled: z.boolean(),
      }),
      run: async ({projectName, environmentName, isEnabled, ...query}) => {
        const {rows, dockerError} = await service.loadUpdateRows();
        if (dockerError !== null) {
          return refuse(dockerError);
        }
        const {groups} = buildResourceList(
          rows,
          {...query, page: 1, size: Math.max(rows.length, 1)},
          LIST_OPTIONS,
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
          await service.patchUpdateResources(
            Object.fromEntries(keys.map(key => [key, {isEnabled}])),
          );
        }
        return succeed(describeEnabledCount(keys.length, isEnabled));
      },
    }),

    tagCheckDismiss: defineOperation({
      name: 'updates_tag_check_dismiss',
      description:
        'Hide the notice about a newer version tag, or about a tag that cannot be compared, until the check finds something else.',
      input: keyInput.extend({
        image: z.string().min(1).max(MAX_IMAGE_LENGTH),
        result: z.enum(DISMISSIBLE_TAG_CHECK_RESULTS),
        tag: z.string().max(MAX_TAG_LENGTH).default(''),
      }),
      run: async ({key, ...tagCheck}) =>
        attachRow(
          key,
          await withUnlockedRow(key, row =>
            row.images.some(({image}) => image === tagCheck.image)
              ? saveChoices(key, 'Notice dismissed.', setting => ({
                  dismissedTagChecks: addDismissedTagCheck(
                    {
                      images: row.images,
                      dismissedTagChecks: setting.dismissedTagChecks,
                    },
                    tagCheck,
                  ),
                }))
              : refuse(`This resource does not run ${tagCheck.image}.`),
          ),
        ),
    }),

    checkStart: defineOperation({
      name: 'updates_check_start',
      description:
        'Check one resource for a newer image now. When there is one, the panel pulls it and redeploys the resource.',
      input: keyInput,
      run: async ({key}) =>
        attachRow(
          key,
          await withUnlockedRow(key, () => {
            service.startUpdateCheck(key);
            return succeed();
          }),
        ),
    }),
  });
}

export const updatesOperations = createUpdatesOperations({
  loadTokenStatus,
  loadUpdateRows,
  patchUpdateResources,
  readUpdateSettings,
  startUpdateCheck: key => updateChecker.checkNow(key),
});
