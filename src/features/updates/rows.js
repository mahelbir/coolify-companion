import {createHash} from 'node:crypto';
import {collectServices, isLockedContainer} from './checker.js';
import {DEFAULT_INTERVAL} from './settings-schema.js';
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

export function describeStatus({record, isLocked, isChecking}) {
  if (isChecking) {
    return {type: 'running', label: 'Checking…', message: '', at: null};
  }
  if (isLocked) {
    return {type: 'neutral', label: 'Built locally', message: '', at: null};
  }
  const status = record && STATUS_BY_RESULT[record.result];
  if (!status) {
    return {type: 'neutral', label: 'Never checked', message: '', at: null};
  }
  return {...status, message: record.message, at: record.checkedAt};
}

export function buildUpdateRows({
  containers,
  repoDigests,
  services,
  records,
  links,
  isChecking,
}) {
  return collectServices(containers).map(container => {
    const setting = services[container.key];
    const record = records[container.key];
    const isLocked = isLockedContainer(container, repoDigests);
    const isRowChecking = isChecking(container.key);
    return {
      id: toRowId(container.key),
      key: container.key,
      project: container.project,
      service: container.service,
      name: container.name,
      projectName: container.projectName,
      environmentName: container.environmentName,
      resourceName: container.resourceName,
      serviceLabel:
        container.service !== container.resourceName ? container.service : '',
      image: container.image,
      link: links.get(container.project) ?? null,
      isLocked,
      isEnabled: !isLocked && setting?.isEnabled === true,
      interval: setting?.interval ?? DEFAULT_INTERVAL,
      isChecking: isRowChecking,
      result: isLocked ? null : (record?.result ?? null),
      status: describeStatus({record, isLocked, isChecking: isRowChecking}),
    };
  });
}
