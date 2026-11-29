import {describe, expect, it} from 'vitest';
import {
  buildUpdateRows,
  describeStatus,
  toRowId,
  UPDATE_FILTERS,
} from '../../src/features/updates/rows.js';
import {CheckResult} from '../../src/features/updates/state-schema.js';

function makeContainer(project, service, resourceName = service) {
  return {
    id: `${project}-${service}`,
    key: `${project}/${service}`,
    project,
    service,
    name: `${service}-1`,
    image: `${service}:latest`,
    imageId: `sha256:${service}`,
    projectName: 'Main',
    environmentName: 'production',
    resourceName,
  };
}

const containers = [
  makeContainer('p1', 'web', 'shop'),
  makeContainer('p1', 'web', 'shop'),
  makeContainer('p2', 'built'),
  makeContainer('p3', 'db'),
];

const repoDigests = new Map([
  ['sha256:web', ['web@sha256:1']],
  ['sha256:built', []],
  ['sha256:db', ['db@sha256:1']],
]);

function build(overrides = {}) {
  return buildUpdateRows({
    containers,
    repoDigests,
    services: {
      'p1/web': {isEnabled: true, interval: '6h'},
      'p2/built': {isEnabled: true, interval: '1d'},
    },
    records: {
      'p1/web': {
        checkedAt: '2026-01-01T00:00:00.000Z',
        result: CheckResult.OUTDATED,
        message: 'Newer image found.',
      },
    },
    links: new Map([['p1', 'https://coolify.example.com/project/a']]),
    isChecking: () => false,
    ...overrides,
  });
}

describe('buildUpdateRows', () => {
  it('builds one row per service with its settings and status', () => {
    const rows = build();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      key: 'p1/web',
      resourceName: 'shop',
      serviceLabel: 'web',
      isEnabled: true,
      interval: '6h',
      isLocked: false,
      link: 'https://coolify.example.com/project/a',
      result: CheckResult.OUTDATED,
      status: {type: 'warning', label: 'Newer image found'},
    });
  });

  it('leaves out pull request previews', () => {
    const preview = {
      ...makeContainer('p1-pr-5', 'web', 'shop'),
      labels: {'coolify.pullRequestId': '5'},
    };
    const rows = build({containers: [...containers, preview]});
    expect(rows.map(row => row.key)).toEqual(['p1/web', 'p2/built', 'p3/db']);
  });

  it('locks a locally built image and never shows it enabled', () => {
    const built = build()[1];
    expect(built).toMatchObject({
      isLocked: true,
      isEnabled: false,
      status: {label: 'Built locally'},
    });
  });

  it('defaults the interval and leaves out a missing link', () => {
    const db = build()[2];
    expect(db).toMatchObject({
      interval: '1d',
      link: null,
      serviceLabel: '',
      status: {label: 'Never checked'},
    });
  });

  it('shows a running check', () => {
    const rows = build({isChecking: key => key === 'p3/db'});
    expect(rows[2].status).toMatchObject({type: 'running', label: 'Checking…'});
  });

  it('feeds the filters', () => {
    const rows = build();
    const count = key =>
      rows.filter(UPDATE_FILTERS.find(option => option.key === key).match)
        .length;
    expect(count('all')).toBe(3);
    expect(count('enabled')).toBe(1);
    expect(count('outdated')).toBe(1);
    expect(count('errors')).toBe(0);
  });
});

describe('describeStatus', () => {
  it('describes an error with its message', () => {
    expect(
      describeStatus({
        record: {checkedAt: 'x', result: CheckResult.ERROR, message: 'boom'},
        isLocked: false,
        isChecking: false,
      }),
    ).toEqual({type: 'error', label: 'Error', message: 'boom', at: 'x'});
  });

  it('describes a queued deploy', () => {
    expect(
      describeStatus({
        record: {checkedAt: 'x', result: CheckResult.DEPLOY_QUEUED},
        isLocked: false,
        isChecking: false,
      }).label,
    ).toBe('Deploy queued');
  });
});

describe('toRowId', () => {
  it('gives a stable, safe element id', () => {
    expect(toRowId('a/b')).toMatch(/^update-[0-9a-f]{16}$/);
    expect(toRowId('a/b')).toBe(toRowId('a/b'));
  });
});
