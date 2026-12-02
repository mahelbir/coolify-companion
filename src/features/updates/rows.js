import {createHash} from 'node:crypto';
import {groupBy} from 'es-toolkit';
import {collectResources, isLockedContainer} from './checker.js';
import {getResourceSettings, isServiceExcluded} from './settings-schema.js';
import {CheckResult} from './state-schema.js';

const ROW_ID_LENGTH = 16;

export const UPDATE_FILTERS = Object.freeze([
  {key: 'all', label: 'All', match: () => true},
  {key: 'enabled', label: 'Enabled', match: row => row.isEnabled},
  {
    key: 'outdated',
    label: 'Outdated',
    match: row =>
      row.result === CheckResult.OUTDATED ||
      row.result === CheckResult.DEPLOY_QUEUED,
  },
  {
    key: 'errors',
    label: 'Errors',
    match: row => row.result === CheckResult.ERROR,
  },
]);

export const UPDATE_FILTER_KEYS = Object.freeze(
  UPDATE_FILTERS.map(option => option.key),
);

const STATUS_BY_RESULT = Object.freeze({
  [CheckResult.UP_TO_DATE]: {type: 'success', label: 'Up to date'},
  [CheckResult.OUTDATED]: {type: 'warning', label: 'Newer image found'},
  [CheckResult.DEPLOY_QUEUED]: {type: 'success', label: 'Deploy queued'},
  [CheckResult.ERROR]: {type: 'error', label: 'Error'},
});

export function toRowId(key) {
  const digest = createHash('sha256').update(key).digest('hex');
  return `update-${digest.slice(0, ROW_ID_LENGTH)}`;
}

export function describeStatus({
  record,
  isLocked,
  isChecking,
  isIdleWhileEnabled = false,
}) {
  if (isChecking) {
    return {type: 'running', label: 'Checking…', message: '', at: null};
  }
  if (isLocked) {
    return {type: 'neutral', label: 'Built locally', message: '', at: null};
  }
  if (isIdleWhileEnabled) {
    return {
      type: 'warning',
      label: 'Nothing to check',
      message: 'Every image of this resource is left out.',
      at: null,
    };
  }
  const status = record && STATUS_BY_RESULT[record.result];
  if (!status) {
    return {type: 'neutral', label: 'Never checked', message: '', at: null};
  }
  return {...status, message: record.message, at: record.checkedAt};
}

export function toImageGroups(services, {setting, imageOrigins, record}) {
  return Object.entries(groupBy(services, service => service.image)).map(
    ([image, group]) => {
      const names = group.map(service => service.service);
      const includedNames = names.filter(
        name => !isServiceExcluded(setting, name),
      );
      return {
        image,
        services: names,
        tickedServices: includedNames.length > 0 ? includedNames : names,
        isLocked: group.every(service =>
          isLockedContainer(service, {imageOrigins, record}),
        ),
        isIncluded: includedNames.length > 0,
      };
    },
  );
}

export function buildUpdateRows({
  containers,
  imageOrigins,
  resources,
  records,
  links,
  isChecking,
}) {
  return collectResources(containers).map(resource => {
    const setting = getResourceSettings(resources, resource.key);
    const record = records[resource.key];
    const images = toImageGroups(resource.services, {
      setting,
      imageOrigins,
      record,
    });
    const isLocked = images.every(image => image.isLocked);
    const isRowChecking = isChecking(resource.key);
    const isEnabled = !isLocked && setting.isEnabled;
    const hasCheckedImage = images.some(
      image => !image.isLocked && image.isIncluded,
    );
    return {
      id: toRowId(resource.key),
      key: resource.key,
      project: resource.project,
      projectName: resource.projectName,
      environmentName: resource.environmentName,
      resourceName: resource.resourceName,
      service: resource.serviceNames.join(', '),
      serviceLabel: resource.serviceLabel,
      name: resource.containers.map(container => container.name).join(', '),
      image: images.map(image => image.image).join(' '),
      images,
      hasImageChoice:
        images.filter(image => !image.isLocked).length > 1 ||
        images.some(image => !image.isLocked && !image.isIncluded),
      link: links.get(resource.project) ?? null,
      isLocked,
      isEnabled,
      hasCheckedImage,
      excludedServices: setting.excludedServices,
      interval: setting.interval,
      isChecking: isRowChecking,
      result: isLocked ? null : (record?.result ?? null),
      status: describeStatus({
        record,
        isLocked,
        isChecking: isRowChecking,
        isIdleWhileEnabled: isEnabled && !hasCheckedImage,
      }),
    };
  });
}
