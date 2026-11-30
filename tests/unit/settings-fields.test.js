import {describe, expect, it} from 'vitest';
import {
  intervalField,
  mergeExclusions,
  toIntervalMs,
} from '../../src/lib/settings-fields.js';

describe('mergeExclusions', () => {
  it('changes only the items the form showed', () => {
    expect(
      mergeExclusions(['gone', 'a'], {
        shown: ['a', 'b', 'c'],
        checked: ['a', 'c'],
      }),
    ).toEqual(['gone', 'b']);
  });

  it('keeps every saved exclusion when nothing was shown', () => {
    expect(mergeExclusions(['a'], {shown: [], checked: []})).toEqual(['a']);
  });
});

describe('toIntervalMs', () => {
  it.each([
    ['1d', 86400000],
    ['12h', 43200000],
    ['30m', 1800000],
    ['1.5h', 5400000],
    ['1w', 604800000],
    ['1m', 60000],
    ['2 hours', 7200000],
  ])('parses %s', (text, expected) => {
    expect(toIntervalMs(text)).toBe(expected);
  });

  it.each(['', 'abc', '500ms', '0s', '59s', '-1h', '3600000', '90', null])(
    'rejects %s',
    text => {
      expect(toIntervalMs(text)).toBe(null);
    },
  );
});

describe('intervalField', () => {
  it('trims and accepts a duration', () => {
    expect(intervalField.parse(' 1d ')).toBe('1d');
  });

  it('rejects text that is not a duration', () => {
    expect(intervalField.safeParse('soon').success).toBe(false);
  });

  it.each(['60', '30s'])('rejects %s with a clear message', text => {
    const result = intervalField.safeParse(text);
    expect(result.success).toBe(false);
    expect(result.error.issues[0].message).toBe(
      'Must be a duration such as 30m, 12h or 1d',
    );
  });
});
