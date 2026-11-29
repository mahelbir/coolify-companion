import {z} from 'zod';
import {intervalField} from '../../lib/settings-fields.js';

export const DEFAULT_INTERVAL = '1d';

const serviceSchema = z.object({
  isEnabled: z.boolean().default(false),
  interval: intervalField.default(DEFAULT_INTERVAL).catch(DEFAULT_INTERVAL),
});

export const updatesSettingsSchema = z
  .object({
    services: z.record(z.string(), serviceSchema).prefault({}),
  })
  .prefault({});
