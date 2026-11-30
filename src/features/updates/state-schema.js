import {z} from 'zod';

export const CheckResult = Object.freeze({
  UP_TO_DATE: 'up-to-date',
  OUTDATED: 'outdated',
  DEPLOY_QUEUED: 'deploy-queued',
  ERROR: 'error',
});

const recordSchema = z.object({
  checkedAt: z.string(),
  result: z.enum(Object.values(CheckResult)),
  message: z.string().default(''),
});

const runErrorSchema = z.object({
  at: z.string(),
  message: z.string(),
});

export const updatesStateSchema = z
  .object({
    resources: z.record(z.string(), recordSchema).prefault({}),
    tokenError: runErrorSchema.nullable().default(null),
  })
  .prefault({});
