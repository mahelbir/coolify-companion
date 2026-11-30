import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import * as path from 'node:path';
import {FileSettingsStore, Settings} from '@mahelbir/settings';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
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
        },
        p2: {
          isEnabled: false,
          interval: '1d',
          excludedServices: [],
          onlyServices: ['app'],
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
