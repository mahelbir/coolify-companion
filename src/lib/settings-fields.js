import * as path from 'node:path';
import {isPlainObject, uniq} from 'es-toolkit';
import ms from 'ms';
import {z} from 'zod';
import {TASK_INTERVAL_MS} from './tasks.js';

const UNIT_SUFFIX = /[a-z]$/i;
const RESOURCE_KEY_PATTERN = /^[^/]+$/;
const RESOURCE_KEY_HELP = 'Name the resource by the key the list shows.';
const MAX_RESOURCE_KEY_LENGTH = 512;
const ABSOLUTE_PATH_HELP = 'Must be an absolute path';
export const INTERVAL_EXAMPLES = '30m, 12h or 1d';
const MAX_INTERVAL_LENGTH = 64;
const INTERVAL_HELP = `Must be a duration such as ${INTERVAL_EXAMPLES}`;

export function toIntervalMs(text) {
  const input = String(text ?? '').trim();
  if (!UNIT_SUFFIX.test(input)) {
    return null;
  }
  const value = ms(input);
  return Number.isFinite(value) && value >= TASK_INTERVAL_MS ? value : null;
}

export const intervalField = z
  .string({error: INTERVAL_HELP})
  .trim()
  .max(MAX_INTERVAL_LENGTH, {error: INTERVAL_HELP})
  .refine(value => toIntervalMs(value) !== null, {error: INTERVAL_HELP});

export const resourceKeyField = z
  .string({error: RESOURCE_KEY_HELP})
  .trim()
  .max(MAX_RESOURCE_KEY_LENGTH, {error: RESOURCE_KEY_HELP})
  .regex(RESOURCE_KEY_PATTERN, {error: RESOURCE_KEY_HELP});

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

export const absolutePathField = z
  .string({error: ABSOLUTE_PATH_HELP})
  .trim()
  .refine(path.isAbsolute, {error: ABSOLUTE_PATH_HELP});
