import {maxBy} from 'es-toolkit';
import {z} from 'zod';
import {migrateServiceEntries} from '../../lib/settings-fields.js';

export const CheckResult = Object.freeze({
  UP_TO_DATE: 'up-to-date',
  OUTDATED: 'outdated',
  DEPLOY_QUEUED: 'deploy-queued',
  ERROR: 'error',
});

export const TagCheckResult = Object.freeze({
  NEWER: 'newer',
  CURRENT: 'current',
  INCOMPARABLE: 'incomparable',
  ERROR: 'error',
});

const tagCheckSchema = z.object({
  image: z.string(),
  result: z.enum(Object.values(TagCheckResult)),
  tag: z.string().default(''),
  message: z.string().default(''),
});

const recordSchema = z.object({
  checkedAt: z.string(),
  result: z.enum(Object.values(CheckResult)),
  message: z.string().default(''),
  deployDigests: z.array(z.string()).default([]),
  checkedImageIds: z.array(z.string()).optional(),
  tagChecks: z.array(tagCheckSchema).default([]),
});

const runErrorSchema = z.object({
  at: z.string(),
  message: z.string(),
});

function toResourceRecord(services) {
  const records = services
    .map(({setting}) => recordSchema.safeParse(setting).data)
    .filter(record => record && Number.isFinite(Date.parse(record.checkedAt)));
  return maxBy(records, record => Date.parse(record.checkedAt));
}

export const updatesStateSchema = z
  .preprocess(
    value => migrateServiceEntries(value, toResourceRecord),
    z.object({
      resources: z.record(z.string(), recordSchema).prefault({}),
      tokenError: runErrorSchema.nullable().default(null),
    }),
  )
  .prefault({});
