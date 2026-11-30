import {z} from 'zod';
import {absolutePathField, intervalField} from '../../lib/settings-fields.js';

export const MAX_KEEP = 100000;
const DEFAULT_INTERVAL = '1h';

export const backupsServiceSchema = z.object({
  isEnabled: z.boolean().default(false),
  interval: intervalField.default(DEFAULT_INTERVAL).catch(DEFAULT_INTERVAL),
  keepCount: z.number().int().min(0).max(MAX_KEEP).default(2),
  keepDays: z.number().int().min(0).max(MAX_KEEP).default(0),
});

export const backupsSettingsSchema = z
  .object({
    readyPath: absolutePathField.default('/data/backup-ready'),
    coolifyBackupsPath: absolutePathField.default('/data/coolify/backups'),
    isCoolifyStagingEnabled: z.boolean().default(false),
    isVolumeScanEnabled: z.boolean().default(false),
    services: z.record(z.string(), backupsServiceSchema).prefault({}),
  })
  .prefault({});

export function getServiceSettings(services, key) {
  return backupsServiceSchema.parse(services?.[key] ?? {});
}
