import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {FileSettingsStore, Settings} from '@mahelbir/settings';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {backupsStateSchema} from '../../src/features/backups/state-schema.js';
import {updatesStateSchema} from '../../src/features/updates/state-schema.js';
import {settingsSchema} from '../../src/lib/settings.js';

let dir;
let file;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'settings-migration-'));
  file = path.join(dir, 'settings.json');
});

afterEach(() => {
  rmSync(dir, {recursive: true, force: true});
});

describe('moving per-service state', () => {
  it('keeps the newest update record of each resource', () => {
    const records = updatesStateSchema.parse({
      services: {
        'p1/web': {checkedAt: '2026-01-01T00:00:00.000Z', result: 'outdated'},
        'p1/db': {checkedAt: '2026-01-02T00:00:00.000Z', result: 'up-to-date'},
        'p2/app': {checkedAt: 'never', result: 'error'},
      },
    }).resources;
    expect(records).toEqual({
      p1: {
        checkedAt: '2026-01-02T00:00:00.000Z',
        result: 'up-to-date',
        message: '',
        deployDigests: [],
        tagChecks: [],
      },
    });
  });

  it('merges the scans and keeps the newest snapshot of each resource', () => {
    const {resources} = backupsStateSchema.parse({
      services: {
        'p1/web': {
          databases: ['/data/app.db'],
          scannedAt: 200,
          scanError: '',
          lastSnapshot: {at: 10, status: 'success', message: '1 snapshot'},
        },
        'p1/worker': {
          databases: ['/data/app.db', '/data/cache.db'],
          scannedAt: 100,
          scanError: 'Cannot read /data/x',
          lastSnapshot: {at: 20, status: 'error', message: 'boom'},
        },
      },
    });
    expect(resources.p1).toEqual({
      databases: [
        {path: '/data/app.db', services: ['web', 'worker']},
        {path: '/data/cache.db', services: ['worker']},
      ],
      scannedAt: 100,
      scanError: 'Cannot read /data/x',
      lastSnapshot: {at: 20, status: 'error', message: 'boom'},
    });
  });
});

describe('moving per-service settings', () => {
  it('keeps every moved choice when the first save patches one resource', async () => {
    writeFileSync(
      file,
      JSON.stringify({
        updates: {
          services: {
            'p1/web': {isEnabled: true, interval: '6h'},
            'p1/db': {isEnabled: false, interval: '1d'},
            'p2/app': {isEnabled: true, interval: '1d'},
          },
        },
        backups: {
          services: {
            'p3/web': {isEnabled: true, interval: '2h', keepCount: 3},
            'p4/app': {isEnabled: true, interval: '1h', keepCount: 1},
          },
        },
      }),
    );
    const settings = new Settings({
      store: new FileSettingsStore(file),
      schema: settingsSchema,
    });
    await settings.patch({
      updates: {resources: {p2: {isEnabled: false}}},
      backups: {resources: {p4: {keepCount: 5}}},
    });
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.updates).toEqual({
      resources: {
        p1: {
          isEnabled: true,
          interval: '6h',
          excludedServices: [],
          onlyServices: ['web'],
          dismissedTagChecks: [],
        },
        p2: {
          isEnabled: false,
          interval: '1d',
          excludedServices: [],
          onlyServices: ['app'],
          dismissedTagChecks: [],
        },
      },
    });
    expect(saved.backups.services).toBeUndefined();
    expect(saved.backups.resources).toMatchObject({
      p3: {isEnabled: true, interval: '2h', keepCount: 3},
      p4: {isEnabled: true, interval: '1h', keepCount: 5},
    });
  });
});
