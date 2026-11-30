import {minBy} from 'es-toolkit';
import {z} from 'zod';
import {
  absolutePathField,
  intervalField,
  migrateServiceEntries,
  toIntervalMs,
} from '../../lib/settings-fields.js';

export const MAX_KEEP = 100000;
const DEFAULT_INTERVAL = '1h';
const KEEP_ALL = 0;

export const backupsResourceSchema = z.object({
  isEnabled: z.boolean().default(false),
  interval: intervalField.default(DEFAULT_INTERVAL).catch(DEFAULT_INTERVAL),
  keepCount: z.number().int().min(0).max(MAX_KEEP).default(2),
  keepDays: z.number().int().min(0).max(MAX_KEEP).default(0),
  excludedDatabases: z.array(z.string()).default([]),
  onlyServices: z.array(z.string()).nullable().default(null),
});

export function isDatabaseExcluded(setting, database) {
  const onlyServices = setting?.onlyServices ?? null;
  return (
    (setting?.excludedDatabases ?? []).includes(database.path) ||
    (onlyServices !== null &&
      !database.services.some(service => onlyServices.includes(service)))
  );
}

function toLongestKeep(values) {
  return values.includes(KEEP_ALL) ? KEEP_ALL : Math.max(...values);
}

function toResourceSettings(services) {
  const enabled = services.filter(({setting}) => setting.isEnabled === true);
  const chosen = (enabled.length > 0 ? enabled : services).map(
    ({setting}) =>
      backupsResourceSchema.safeParse(setting).data ??
      backupsResourceSchema.parse({}),
  );
  return {
    isEnabled: enabled.length > 0,
    interval: minBy(chosen, ({interval}) => toIntervalMs(interval)).interval,
    keepCount: toLongestKeep(chosen.map(({keepCount}) => keepCount)),
    keepDays: toLongestKeep(chosen.map(({keepDays}) => keepDays)),
    excludedDatabases: [],
    onlyServices:
      enabled.length > 0 ? enabled.map(({service}) => service) : null,
  };
}

export const backupsSettingsSchema = z
  .preprocess(
    value => migrateServiceEntries(value, toResourceSettings),
    z.object({
      readyPath: absolutePathField.default('/data/backup-ready'),
      coolifyBackupsPath: absolutePathField.default('/data/coolify/backups'),
      isCoolifyStagingEnabled: z.boolean().default(false),
      isVolumeScanEnabled: z.boolean().default(false),
      resources: z.record(z.string(), backupsResourceSchema).prefault({}),
    }),
  )
  .prefault({});

export function getResourceSettings(resources, key) {
  return backupsResourceSchema.parse(resources?.[key] ?? {});
}
