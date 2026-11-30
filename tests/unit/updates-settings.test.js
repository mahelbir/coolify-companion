import {describe, expect, it} from 'vitest';
import {
  isServiceExcluded,
  updatesSettingsSchema,
} from '../../src/features/updates/settings-schema.js';

describe('updatesSettingsSchema', () => {
  it('moves per-service choices onto their resource once', () => {
    const settings = updatesSettingsSchema.parse({
      services: {
        'p1/web': {isEnabled: true, interval: '1d'},
        'p1/worker': {isEnabled: true, interval: '6h'},
        'p1/db': {isEnabled: false, interval: '1d'},
        'p2/app': {isEnabled: false, interval: '12h'},
        broken: {isEnabled: true},
      },
    });
    expect(settings).toEqual({
      resources: {
        p1: {
          isEnabled: true,
          interval: '6h',
          excludedServices: [],
          onlyServices: ['web', 'worker'],
        },
        p2: {
          isEnabled: false,
          interval: '1d',
          excludedServices: [],
          onlyServices: null,
        },
      },
    });
  });

  it('keeps resource settings once they exist', () => {
    const resources = {
      p1: {isEnabled: false, interval: '1d', excludedServices: []},
    };
    expect(
      updatesSettingsSchema.parse({
        resources,
        services: {'p1/web': {isEnabled: true, interval: '6h'}},
      }),
    ).toEqual({resources: {p1: {...resources.p1, onlyServices: null}}});
    expect(updatesSettingsSchema.parse(undefined)).toEqual({resources: {}});
  });
});

describe('isServiceExcluded', () => {
  it('leaves out excluded services and, after a move, untouched ones', () => {
    const moved = {excludedServices: [], onlyServices: ['web']};
    expect(isServiceExcluded(moved, 'web')).toBe(false);
    expect(isServiceExcluded(moved, 'postgres')).toBe(true);
    const chosen = {excludedServices: ['postgres'], onlyServices: null};
    expect(isServiceExcluded(chosen, 'web')).toBe(false);
    expect(isServiceExcluded(chosen, 'postgres')).toBe(true);
    expect(isServiceExcluded(undefined, 'web')).toBe(false);
  });
});
