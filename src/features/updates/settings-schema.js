import {minBy} from 'es-toolkit';
import {z} from 'zod';
import {
  intervalField,
  migrateServiceSettings,
  toIntervalMs,
} from '../../lib/settings-fields.js';

export const DEFAULT_INTERVAL = '1d';

const resourceSchema = z.object({
  isEnabled: z.boolean().default(false),
  interval: intervalField.default(DEFAULT_INTERVAL).catch(DEFAULT_INTERVAL),
  excludedServices: z.array(z.string()).default([]),
});

function toResourceSettings(services) {
  const enabled = services.filter(({setting}) => setting.isEnabled === true);
  const fastest = minBy(
    enabled,
    ({setting}) => toIntervalMs(setting.interval) ?? Infinity,
  );
  return {
    isEnabled: enabled.length > 0,
    interval: fastest?.setting.interval ?? DEFAULT_INTERVAL,
    excludedServices:
      enabled.length > 0
        ? services
            .filter(({setting}) => setting.isEnabled !== true)
            .map(({service}) => service)
        : [],
  };
}

export const updatesSettingsSchema = z
  .preprocess(
    value => migrateServiceSettings(value, toResourceSettings),
    z.object({
      resources: z.record(z.string(), resourceSchema).prefault({}),
    }),
  )
  .prefault({});

export function getResourceSettings(resources, key) {
  return resourceSchema.parse(resources?.[key] ?? {});
}
