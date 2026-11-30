import * as path from 'node:path';
import ms from 'ms';
import {z} from 'zod';
import {TASK_INTERVAL_MS} from './tasks.js';

const UNIT_SUFFIX = /[a-z]$/i;

export function toIntervalMs(text) {
  const input = String(text ?? '').trim();
  if (!UNIT_SUFFIX.test(input)) {
    return null;
  }
  const value = ms(input);
  return Number.isFinite(value) && value >= TASK_INTERVAL_MS ? value : null;
}

export const intervalField = z
  .string()
  .trim()
  .refine(
    value => toIntervalMs(value) !== null,
    'Must be a duration such as 30m, 12h or 1d',
  );

export const checkboxField = z
  .enum(['true', 'false'])
  .optional()
  .transform(value => value === 'true');

export function listField(arraySchema) {
  return z.preprocess(
    value => (value === undefined ? [] : [value].flat()),
    arraySchema,
  );
}

export const absolutePathField = z
  .string()
  .trim()
  .refine(path.isAbsolute, 'Must be an absolute path');
