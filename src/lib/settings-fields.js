import * as path from 'node:path';
import {isPlainObject, uniq} from 'es-toolkit';
import ms from 'ms';
import {z} from 'zod';
import {TASK_INTERVAL_MS} from './tasks.js';

const UNIT_SUFFIX = /[a-z]$/i;
export const INTERVAL_EXAMPLES = '30m, 12h or 1d';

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
    `Must be a duration such as ${INTERVAL_EXAMPLES}`,
  );

export const checkboxField = z
  .enum(['true', 'false'])
  .optional()
  .transform(value => value === 'true');

export function migrateServiceEntries(value, toResourceEntry) {
  if (!isPlainObject(value) || !isPlainObject(value.services)) {
    return value;
  }
  const byProject = new Map();
  for (const [key, setting] of Object.entries(value.services)) {
    const [project, service] = key.split('/');
    if (project && service && isPlainObject(setting)) {
      byProject.set(project, [
        ...(byProject.get(project) ?? []),
        {service, setting},
      ]);
    }
  }
  const moved = Object.fromEntries(
    [...byProject]
      .map(([project, services]) => [project, toResourceEntry(services)])
      .filter(([, entry]) => entry !== undefined),
  );
  const saved = isPlainObject(value.resources) ? value.resources : {};
  const resources = {...moved};
  for (const [project, resource] of Object.entries(saved)) {
    resources[project] = isPlainObject(resource)
      ? {...moved[project], ...resource}
      : resource;
  }
  return {...value, resources};
}

export function mergeExclusions(saved, {shown, checked}) {
  const shownItems = new Set(shown);
  const checkedItems = new Set(checked);
  return uniq([
    ...saved.filter(item => !shownItems.has(item)),
    ...shown.filter(item => !checkedItems.has(item)),
  ]);
}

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
