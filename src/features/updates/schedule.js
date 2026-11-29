import {toIntervalMs} from '../../lib/settings-fields.js';
import {DEFAULT_INTERVAL} from './settings-schema.js';
import {CheckResult} from './state-schema.js';

export const TOLERANCE_MS = 10000;
export const RETRY_MS = 60 * 60 * 1000;

const RETRY_RESULTS = new Set([
  CheckResult.OUTDATED,
  CheckResult.DEPLOY_QUEUED,
  CheckResult.ERROR,
]);

export function getIntervalMs(interval) {
  return toIntervalMs(interval) ?? toIntervalMs(DEFAULT_INTERVAL);
}

export function getWaitMs(intervalMs, result) {
  return RETRY_RESULTS.has(result)
    ? Math.min(intervalMs, RETRY_MS)
    : intervalMs;
}

export function isDue({record, interval, now}) {
  const checkedAt = Date.parse(record?.checkedAt ?? '');
  if (!Number.isFinite(checkedAt)) {
    return true;
  }
  const waitMs = getWaitMs(getIntervalMs(interval), record.result);
  return now - checkedAt + TOLERANCE_MS >= waitMs;
}
