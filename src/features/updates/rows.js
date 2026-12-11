import {createHash} from 'node:crypto';
import {groupBy} from 'es-toolkit';
import {parseImageReference} from '../../lib/image-reference.js';
import {collectResources, isLockedContainer} from './checker.js';
import {
  DISMISSIBLE_TAG_CHECK_RESULTS,
  getResourceSettings,
  isServiceExcluded,
} from './settings-schema.js';
import {CheckResult, TagCheckResult} from './state-schema.js';
import {hasTagVersion} from './tags.js';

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

const TAG_NOTICE_UPDATES_HINT =
  'A newer image pushed under this tag is still found and deployed.';

const TAG_NOTICE_BY_RESULT = Object.freeze({
  [TagCheckResult.NEWER]: ({tag}) => ({
    type: 'warning',
    label: `${tag} available`,
    hint: `A newer version is out: ${tag}`,
  }),
  [TagCheckResult.INCOMPARABLE]: ({image}) => {
    const {tag} = parseImageReference(image);
    return hasTagVersion(tag)
      ? {
          type: 'neutral',
          label: 'No similar tags to compare',
          hint: `No other tag in the registry looks like ${tag}, so a newer version cannot be told apart. ${TAG_NOTICE_UPDATES_HINT}`,
        }
      : {
          type: 'neutral',
          label: 'Tag has no version number',
          hint: `The panel finds newer versions by comparing version numbers, and ${tag ?? 'an image without a tag'} has none. ${TAG_NOTICE_UPDATES_HINT}`,
        };
  },
  [TagCheckResult.ERROR]: ({message}) => ({
    type: 'error',
    label: 'Could not list tags',
    hint: message,
  }),
});

export function describeTagNotice(tagCheck, dismissedTagChecks) {
  const describe = tagCheck && TAG_NOTICE_BY_RESULT[tagCheck.result];
  if (!describe) {
    return null;
  }
  const isDismissed = dismissedTagChecks.some(
    dismissed =>
      dismissed.image === tagCheck.image &&
      dismissed.result === tagCheck.result &&
      dismissed.tag === tagCheck.tag,
  );
  if (isDismissed) {
    return null;
  }
  return {
    result: tagCheck.result,
    tag: tagCheck.tag,
    isDismissible: DISMISSIBLE_TAG_CHECK_RESULTS.includes(tagCheck.result),
    ...describe(tagCheck),
  };
}

export function addDismissedTagCheck(row, tagCheck) {
  const images = new Set(row.images.map(({image}) => image));
  return [
    ...row.dismissedTagChecks.filter(
      dismissed => dismissed.image !== tagCheck.image,
    ),
    tagCheck,
  ].filter(dismissed => images.has(dismissed.image));
}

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
      const isLocked = group.every(service =>
        isLockedContainer(service, {imageOrigins, record}),
      );
      const isIncluded = includedNames.length > 0;
      const tagCheck = (record?.tagChecks ?? []).find(
        check => check.image === image,
      );
      return {
        image,
        services: names,
        tickedServices: isIncluded ? includedNames : names,
        isLocked,
        isIncluded,
        tagNotice:
          isLocked || !isIncluded
            ? null
            : describeTagNotice(tagCheck, setting.dismissedTagChecks),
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
      dismissedTagChecks: setting.dismissedTagChecks,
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
