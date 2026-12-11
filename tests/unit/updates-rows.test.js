import {describe, expect, it} from 'vitest';
import {
  addDismissedTagCheck,
  buildUpdateRows,
  describeStatus,
  describeTagNotice,
  toRowId,
  UPDATE_FILTERS,
} from '../../src/features/updates/rows.js';
import {ImageOrigin} from '../../src/features/updates/images.js';
import {
  CheckResult,
  TagCheckResult,
} from '../../src/features/updates/state-schema.js';

function makeContainer(
  project,
  service,
  {resourceName = service, image = `${service}:latest`, replica = 1} = {},
) {
  return {
    id: `${project}-${service}-${replica}`,
    key: `${project}/${service}`,
    project,
    service,
    name: `${service}-${replica}`,
    image,
    imageId: `sha256:${service}`,
    projectName: 'Main',
    environmentName: 'production',
    resourceName,
    labels: {'coolify.resourceName': resourceName},
  };
}

const containers = [
  makeContainer('p1', 'web', {resourceName: 'shop'}),
  makeContainer('p1', 'web', {resourceName: 'shop', replica: 2}),
  makeContainer('p1', 'migrate', {resourceName: 'shop', image: 'web:latest'}),
  makeContainer('p1', 'db', {resourceName: 'shop', image: 'postgres:17'}),
  makeContainer('p2', 'built'),
  makeContainer('p3', 'db'),
];

const imageOrigins = new Map([
  ['sha256:web', ImageOrigin.REGISTRY],
  ['sha256:migrate', ImageOrigin.REGISTRY],
  ['sha256:db', ImageOrigin.REGISTRY],
  ['sha256:built', ImageOrigin.LOCAL],
]);

function build(overrides = {}) {
  return buildUpdateRows({
    containers,
    imageOrigins,
    resources: {
      p1: {isEnabled: true, interval: '6h', excludedServices: ['db']},
      p2: {isEnabled: true, interval: '1d'},
    },
    records: {
      p1: {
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
  it('builds one row per resource with its settings and status', () => {
    const rows = build();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      key: 'p1',
      resourceName: 'shop',
      serviceLabel: 'web, migrate, db',
      isEnabled: true,
      interval: '6h',
      isLocked: false,
      link: 'https://coolify.example.com/project/a',
      result: CheckResult.OUTDATED,
      status: {type: 'warning', label: 'Newer image found'},
    });
  });

  it('groups services that share an image and marks the excluded ones', () => {
    const [shop] = build();
    expect(shop.images).toEqual([
      {
        image: 'web:latest',
        services: ['web', 'migrate'],
        tickedServices: ['web', 'migrate'],
        isLocked: false,
        isIncluded: true,
        tagNotice: null,
      },
      {
        image: 'postgres:17',
        services: ['db'],
        tickedServices: ['db'],
        isLocked: false,
        isIncluded: false,
        tagNotice: null,
      },
    ]);
    expect(shop.hasImageChoice).toBe(true);
    expect(build()[2].hasImageChoice).toBe(false);
  });

  it('ticks a shared image for only its included services', () => {
    const [shop] = build({
      resources: {p1: {isEnabled: true, excludedServices: ['migrate']}},
    });
    expect(shop.images[0]).toMatchObject({
      services: ['web', 'migrate'],
      tickedServices: ['web'],
      isIncluded: true,
    });
  });

  it('says when an enabled resource has no image left to check', () => {
    const [shop] = build({
      resources: {
        p1: {isEnabled: true, excludedServices: ['web', 'migrate', 'db']},
      },
    });
    expect(shop).toMatchObject({
      hasCheckedImage: false,
      status: {type: 'warning', label: 'Nothing to check'},
    });
    expect(build()[0].hasCheckedImage).toBe(true);
  });

  it('leaves out pull request previews', () => {
    const preview = {
      ...makeContainer('p1-pr-5', 'web', {resourceName: 'shop'}),
      labels: {'coolify.pullRequestId': '5'},
    };
    const rows = build({containers: [...containers, preview]});
    expect(rows.map(row => row.key)).toEqual(['p1', 'p2', 'p3']);
  });

  it('locks a resource whose images are all built locally', () => {
    const built = build()[1];
    expect(built).toMatchObject({
      isLocked: true,
      isEnabled: false,
      status: {label: 'Built locally'},
    });
  });

  it('opens an untagged image only when the last check saw it', () => {
    const untagged = new Map([
      ...imageOrigins,
      ['sha256:built', ImageOrigin.UNKNOWN],
    ]);
    const buildWithRecord = checkedImageIds =>
      build({
        imageOrigins: untagged,
        records: {
          p2: {
            checkedAt: '2026-01-01T00:00:00.000Z',
            result: CheckResult.OUTDATED,
            checkedImageIds,
          },
        },
      })[1];
    expect(buildWithRecord(['sha256:built']).isLocked).toBe(false);
    expect(buildWithRecord([]).isLocked).toBe(true);
    expect(buildWithRecord(undefined).isLocked).toBe(false);
    expect(build({imageOrigins: untagged, records: {}})[1].isLocked).toBe(true);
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
    const rows = build({isChecking: key => key === 'p3'});
    expect(rows[2].status).toMatchObject({type: 'running', label: 'Checking…'});
  });

  it('shows what the last check found about newer tags', () => {
    const tagChecks = [
      {image: 'web:latest', result: TagCheckResult.INCOMPARABLE, tag: ''},
      {image: 'postgres:17', result: TagCheckResult.NEWER, tag: '18'},
    ];
    const records = {
      p1: {
        checkedAt: '2026-01-01T00:00:00.000Z',
        result: CheckResult.UP_TO_DATE,
        tagChecks,
      },
    };
    const [shop] = build({resources: {p1: {isEnabled: true}}, records});
    expect(build({records})[0].images[1].tagNotice).toBeNull();
    expect(shop.images.map(image => image.tagNotice)).toEqual([
      expect.objectContaining({
        result: TagCheckResult.INCOMPARABLE,
        tag: '',
        label: 'Tag has no version number',
        isDismissible: true,
      }),
      expect.objectContaining({
        result: TagCheckResult.NEWER,
        tag: '18',
        label: '18 available',
        isDismissible: true,
      }),
    ]);
  });

  it('tells a tag without a version from one with no similar tags', () => {
    const describeIncomparable = image =>
      describeTagNotice(
        {image, result: TagCheckResult.INCOMPARABLE, tag: ''},
        [],
      );
    expect(describeIncomparable('redis:latest')).toMatchObject({
      label: 'Tag has no version number',
      hint: expect.stringContaining('A newer image pushed under this tag'),
    });
    expect(describeIncomparable('redis')).toMatchObject({
      label: 'Tag has no version number',
    });
    expect(describeIncomparable('ghcr.io/org/app:v2')).toMatchObject({
      label: 'No similar tags to compare',
      hint: expect.stringContaining('looks like v2'),
    });
  });

  it('hides a dismissed notice until the check finds something else', () => {
    const buildWithTag = tag =>
      build({
        resources: {
          p1: {
            isEnabled: true,
            dismissedTagChecks: [
              {image: 'postgres:17', result: TagCheckResult.NEWER, tag: '18'},
            ],
          },
        },
        records: {
          p1: {
            checkedAt: '2026-01-01T00:00:00.000Z',
            result: CheckResult.UP_TO_DATE,
            tagChecks: [
              {image: 'postgres:17', result: TagCheckResult.NEWER, tag},
            ],
          },
        },
      })[0].images[1].tagNotice;
    expect(buildWithTag('18')).toBeNull();
    expect(buildWithTag('19')).toMatchObject({label: '19 available'});
  });

  it('keeps one dismissed notice per image of the resource', () => {
    const [shop] = build({
      resources: {
        p1: {
          isEnabled: true,
          dismissedTagChecks: [
            {image: 'postgres:17', result: TagCheckResult.NEWER, tag: '18'},
            {image: 'gone:1', result: TagCheckResult.NEWER, tag: '2'},
          ],
        },
      },
    });
    expect(
      addDismissedTagCheck(shop, {
        image: 'postgres:17',
        result: TagCheckResult.NEWER,
        tag: '19',
      }),
    ).toEqual([
      {image: 'postgres:17', result: TagCheckResult.NEWER, tag: '19'},
    ]);
    expect(
      addDismissedTagCheck(shop, {
        image: 'web:latest',
        result: TagCheckResult.INCOMPARABLE,
        tag: '',
      }),
    ).toEqual([
      {image: 'postgres:17', result: TagCheckResult.NEWER, tag: '18'},
      {image: 'web:latest', result: TagCheckResult.INCOMPARABLE, tag: ''},
    ]);
  });

  it('shows a failed tag list without a way to dismiss it', () => {
    const [shop] = build({
      records: {
        p1: {
          checkedAt: '2026-01-01T00:00:00.000Z',
          result: CheckResult.UP_TO_DATE,
          tagChecks: [
            {
              image: 'web:latest',
              result: TagCheckResult.ERROR,
              tag: '',
              message: 'Could not list tags: HTTP 404',
            },
          ],
        },
      },
    });
    expect(shop.images[0].tagNotice).toMatchObject({
      label: 'Could not list tags',
      hint: 'Could not list tags: HTTP 404',
      isDismissible: false,
    });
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
