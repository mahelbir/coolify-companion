import {toIntervalMs} from '../../lib/settings-fields.js';
import {DEFAULT_INTERVAL} from './settings-schema.js';
import {CheckResult} from './state-schema.js';

export const TOLERANCE_MS = 10000;
export const RETRY_MS = 60 * 60 * 1000;
export const DEPLOY_CHECK_MS = 10 * 60 * 1000;

const WAIT_BY_RESULT = Object.freeze({
  [CheckResult.OUTDATED]: RETRY_MS,
  [CheckResult.DEPLOY_QUEUED]: DEPLOY_CHECK_MS,
  [CheckResult.ERROR]: RETRY_MS,
});

export function getIntervalMs(interval) {
  return toIntervalMs(interval) ?? toIntervalMs(DEFAULT_INTERVAL);
}

export function getWaitMs(intervalMs, result) {
  return Math.min(intervalMs, WAIT_BY_RESULT[result] ?? intervalMs);
}

export function isDue({record, interval, now}) {
  const checkedAt = Date.parse(record?.checkedAt ?? '');
  if (!Number.isFinite(checkedAt)) {
    return true;
  }
  const waitMs = getWaitMs(getIntervalMs(interval), record.result);
  return now - checkedAt + TOLERANCE_MS >= waitMs;
}
