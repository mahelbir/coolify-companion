import {describe, expect, it} from 'vitest';
import {buildResourceList} from '../../src/lib/resource-list.js';

function makeRow(
  projectName,
  environmentName,
  resourceName,
  isEnabled = false,
) {
  return {
    projectName,
    environmentName,
    resourceName,
    service: resourceName,
    image: `${resourceName}:latest`,
    name: `${resourceName}-1`,
    isEnabled,
  };
}

const filters = [
  {key: 'all', label: 'All', match: () => true},
  {key: 'enabled', label: 'Enabled', match: row => row.isEnabled},
];

const options = {filters, isEnabled: row => row.isEnabled};

const rows = [
  makeRow('main', 'production', 'pocket-id', true),
  makeRow('main', 'production', 'teamspeak'),
  makeRow('main', 'production', 'aiostreams', true),
  makeRow('clients', 'staging', 'shop'),
  makeRow('clients', 'staging', 'blog'),
];

describe('buildResourceList', () => {
  it('groups rows by project and environment in sorted order', () => {
    const list = buildResourceList(
      rows,
      {q: '', filter: 'all', page: 1, size: 50},
      options,
    );
    expect(list.groups.map(group => group.projectName)).toEqual([
      'clients',
      'main',
    ]);
    expect(list.groups[1].rows.map(row => row.resourceName)).toEqual([
      'aiostreams',
      'pocket-id',
      'teamspeak',
    ]);
    expect(list.groups[1]).toMatchObject({total: 3, enabledCount: 2});
  });

  it('counts every filter over the searched rows', () => {
    const list = buildResourceList(
      rows,
      {q: 'main', filter: 'enabled', page: 1, size: 50},
      options,
    );
    expect(list.filters).toEqual([
      {key: 'all', label: 'All', count: 3},
      {key: 'enabled', label: 'Enabled', count: 2},
    ]);
    expect(list.total).toBe(2);
  });

  it('marks a group that continues from the previous page', () => {
    const list = buildResourceList(
      rows,
      {q: '', filter: 'all', page: 2, size: 3},
      options,
    );
    expect(list).toMatchObject({page: 2, totalPages: 2, from: 4, to: 5});
    expect(list.groups).toHaveLength(1);
    expect(list.groups[0]).toMatchObject({
      projectName: 'main',
      isContinued: true,
      total: 3,
    });
  });

  it('clamps a page past the end', () => {
    const list = buildResourceList(
      rows,
      {q: '', filter: 'all', page: 9, size: 10},
      options,
    );
    expect(list.page).toBe(1);
  });

  it('falls back to the first filter for an unknown key', () => {
    const list = buildResourceList(
      rows,
      {q: '', filter: 'missing', page: 1, size: 10},
      options,
    );
    expect(list.filter).toBe('all');
  });
});
