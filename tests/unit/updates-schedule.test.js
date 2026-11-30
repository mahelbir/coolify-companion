import {describe, expect, it} from 'vitest';
import {
  DEPLOY_CHECK_MS,
  getWaitMs,
  isDue,
  RETRY_MS,
  TOLERANCE_MS,
} from '../../src/features/updates/schedule.js';
import {CheckResult} from '../../src/features/updates/state-schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-01-02T00:00:00Z');

function recordAgo(ms, result = CheckResult.UP_TO_DATE) {
  return {checkedAt: new Date(now - ms).toISOString(), result, message: ''};
}

describe('getWaitMs', () => {
  it('waits the full interval after an up-to-date check', () => {
    expect(getWaitMs(DAY_MS, CheckResult.UP_TO_DATE)).toBe(DAY_MS);
  });

  it('retries an outdated or failed resource within an hour', () => {
    for (const result of [CheckResult.OUTDATED, CheckResult.ERROR]) {
      expect(getWaitMs(DAY_MS, result)).toBe(RETRY_MS);
    }
  });

  it('checks a queued deploy again soon', () => {
    expect(getWaitMs(DAY_MS, CheckResult.DEPLOY_QUEUED)).toBe(DEPLOY_CHECK_MS);
  });

  it('keeps an interval shorter than the retry', () => {
    expect(getWaitMs(5 * 60 * 1000, CheckResult.OUTDATED)).toBe(5 * 60 * 1000);
  });
});

describe('isDue', () => {
  it('is due when never checked', () => {
    expect(isDue({record: undefined, interval: '1d', now})).toBe(true);
  });

  it('is not due before the interval passes', () => {
    expect(isDue({record: recordAgo(DAY_MS / 2), interval: '1d', now})).toBe(
      false,
    );
  });

  it('is due within the tolerance before the interval ends', () => {
    expect(
      isDue({record: recordAgo(DAY_MS - TOLERANCE_MS), interval: '1d', now}),
    ).toBe(true);
    expect(
      isDue({
        record: recordAgo(DAY_MS - TOLERANCE_MS - 1),
        interval: '1d',
        now,
      }),
    ).toBe(false);
  });

  it('rechecks an outdated image after an hour', () => {
    const record = recordAgo(RETRY_MS, CheckResult.OUTDATED);
    expect(isDue({record, interval: '1d', now})).toBe(true);
  });

  it('falls back to the default interval for an invalid value', () => {
    expect(isDue({record: recordAgo(DAY_MS / 2), interval: 'x', now})).toBe(
      false,
    );
  });
});
