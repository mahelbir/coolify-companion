import {describe, expect, it} from 'vitest';
import {TagCheckResult} from '../../src/features/updates/state-schema.js';
import {checkTagVersion} from '../../src/features/updates/tags.js';

function newer(tag) {
  return {result: TagCheckResult.NEWER, tag};
}

const CURRENT = {result: TagCheckResult.CURRENT, tag: ''};
const INCOMPARABLE = {result: TagCheckResult.INCOMPARABLE, tag: ''};

describe('checkTagVersion', () => {
  it('finds the newest tag of the same form', () => {
    expect(checkTagVersion('v4', ['v3', 'v4', 'v5', 'v4.1', '5'])).toEqual(
      newer('v5'),
    );
    expect(
      checkTagVersion('16-alpine', [
        '16-alpine',
        '17',
        '17-bookworm',
        '17-alpine',
        '18-alpine3.22',
      ]),
    ).toEqual(newer('17-alpine'));
  });

  it('compares numbers by value, not by text', () => {
    expect(checkTagVersion('9', ['8', '9', '10', '11'])).toEqual(newer('11'));
    expect(checkTagVersion('1.2.9', ['1.2.9', '1.2.10'])).toEqual(
      newer('1.2.10'),
    );
  });

  it('shows only the newest of several newer tags', () => {
    expect(checkTagVersion('4.2', ['4.2', '4.3', '5.0', '4.10'])).toEqual(
      newer('5.0'),
    );
  });

  it('skips tags whose text differs, such as prereleases', () => {
    expect(
      checkTagVersion('4.2', ['4.1', '4.2', '5.0-rc1', '5.0-beta']),
    ).toEqual(CURRENT);
    expect(
      checkTagVersion('4.2.1-ls123', ['4.2.1-ls123', '4.2.2-ls130']),
    ).toEqual(newer('4.2.2-ls130'));
  });

  it('reads longer versions of the same form, such as v2.11.0 for v2', () => {
    expect(
      checkTagVersion('v2', ['v2', 'v1.6.0', 'v2.11.0', 'latest']),
    ).toEqual(CURRENT);
    expect(checkTagVersion('v2', ['v2', 'v2.11.0', 'v3.0.0'])).toEqual(
      newer('v3.0.0'),
    );
    expect(checkTagVersion('v2', ['v2', 'v3.0.1', 'v3', 'v3.0.0'])).toEqual(
      newer('v3'),
    );
    expect(
      checkTagVersion('16-alpine', ['16-alpine', '17.2-alpine', '17.2']),
    ).toEqual(newer('17.2-alpine'));
    expect(checkTagVersion('4', ['4', '4.9.1', '5.0.0-rc1'])).toEqual(CURRENT);
  });

  it('reports a tag that is already the newest', () => {
    expect(checkTagVersion('5', ['3', '4', '5'])).toEqual(CURRENT);
  });

  it('does not take a date tag for a newer version', () => {
    expect(checkTagVersion('16', ['16', '17', '20241001'])).toEqual(
      newer('17'),
    );
    expect(checkTagVersion('2024.10.1', ['2024.10.1', '2024.11.0'])).toEqual(
      newer('2024.11.0'),
    );
  });

  it('cannot compare a tag without a version or with no tag of its form', () => {
    expect(checkTagVersion('latest', ['latest', '7', '8'])).toEqual(
      INCOMPARABLE,
    );
    expect(checkTagVersion(null, ['7'])).toEqual(INCOMPARABLE);
    expect(checkTagVersion('v4', ['v4', '5.0.0', 'latest'])).toEqual(
      INCOMPARABLE,
    );
    expect(checkTagVersion('16', ['16', '20241001'])).toEqual(INCOMPARABLE);
  });
});
