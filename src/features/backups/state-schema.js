import {maxBy, uniq} from 'es-toolkit';
import {z} from 'zod';
import {migrateServiceEntries} from '../../lib/settings-fields.js';

export const SNAPSHOT_STATUSES = Object.freeze(['success', 'error']);

const timestampField = z.number().nullable().default(null);

const databaseSchema = z.object({
  path: z.string(),
  services: z.array(z.string()).default([]),
});

const lastSnapshotSchema = z.object({
  at: z.number(),
  status: z.enum(SNAPSHOT_STATUSES),
  message: z.string().default(''),
});

const resourceStateSchema = z.object({
  databases: z.array(databaseSchema).default([]).catch([]),
  scannedAt: timestampField,
  scanError: z.string().default(''),
  lastSnapshot: lastSnapshotSchema.nullable().default(null),
});

function toDatabases(services) {
  const byPath = new Map();
  for (const {service, setting} of services) {
    const paths = Array.isArray(setting.databases) ? setting.databases : [];
    for (const databasePath of paths.filter(item => typeof item === 'string')) {
      byPath.set(databasePath, [...(byPath.get(databasePath) ?? []), service]);
    }
  }
  return [...byPath].map(([databasePath, names]) => ({
    path: databasePath,
    services: uniq(names),
  }));
}

function toResourceState(services) {
  const scannedAts = services.map(({setting}) => setting.scannedAt);
  const snapshots = services
    .map(({setting}) => lastSnapshotSchema.safeParse(setting.lastSnapshot).data)
    .filter(Boolean);
  return {
    databases: toDatabases(services),
    scannedAt: scannedAts.every(Number.isFinite)
      ? Math.min(...scannedAts)
      : null,
    scanError: services
      .map(({setting}) => setting.scanError)
      .filter(error => typeof error === 'string' && error !== '')
      .join('\n'),
    lastSnapshot: maxBy(snapshots, snapshot => snapshot.at) ?? null,
  };
}

export const backupsStateSchema = z
  .preprocess(
    value => migrateServiceEntries(value, toResourceState),
    z.object({
      lastRunAt: timestampField,
      lastFinishedAt: timestampField,
      holdUntil: timestampField,
      lastRun: z
        .object({
          startedAt: z.number(),
          finishedAt: z.number(),
          errors: z.array(z.string()).default([]),
        })
        .nullable()
        .default(null),
      scan: z
        .object({
          startedAt: z.number(),
          finishedAt: timestampField,
          error: z.string().default(''),
        })
        .nullable()
        .default(null),
      resources: z.record(z.string(), resourceStateSchema).prefault({}),
    }),
  )
  .prefault({});
