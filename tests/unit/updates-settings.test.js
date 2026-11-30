import {describe, expect, it} from 'vitest';
import {updatesSettingsSchema} from '../../src/features/updates/settings-schema.js';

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
        p1: {isEnabled: true, interval: '6h', excludedServices: ['db']},
        p2: {isEnabled: false, interval: '1d', excludedServices: []},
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
    ).toEqual({resources});
    expect(updatesSettingsSchema.parse(undefined)).toEqual({resources: {}});
  });
});
