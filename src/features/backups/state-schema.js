import {z} from 'zod';

export const SNAPSHOT_STATUSES = Object.freeze(['success', 'error']);

const timestampField = z.number().nullable().default(null);

const databaseSchema = z.object({
  path: z.string(),
  services: z.array(z.string()).default([]),
});

const resourceStateSchema = z.object({
  databases: z.array(databaseSchema).default([]).catch([]),
  scannedAt: timestampField,
  scanError: z.string().default(''),
  lastSnapshot: z
    .object({
      at: z.number(),
      status: z.enum(SNAPSHOT_STATUSES),
      message: z.string().default(''),
    })
    .nullable()
    .default(null),
});

export const backupsStateSchema = z
  .object({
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
  })
  .prefault({});
