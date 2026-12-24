import {minBy, uniq} from 'es-toolkit';
import {z} from 'zod';
import {
  intervalField,
  migrateServiceEntries,
  toIntervalMs,
} from '../../lib/settings-fields.js';
import {TagCheckResult} from './state-schema.js';

export const DEFAULT_INTERVAL = '1d';
export const DISMISSIBLE_TAG_CHECK_RESULTS = Object.freeze([
  TagCheckResult.NEWER,
  TagCheckResult.INCOMPARABLE,
]);

export const dismissedTagCheckSchema = z.object({
  image: z.string(),
  result: z.enum(DISMISSIBLE_TAG_CHECK_RESULTS),
  tag: z.string().default(''),
});

const resourceSchema = z.object({
  isEnabled: z.boolean().default(false),
  interval: intervalField.default(DEFAULT_INTERVAL).catch(DEFAULT_INTERVAL),
  excludedServices: z.array(z.string()).default([]),
  onlyServices: z.array(z.string()).nullable().default(null),
  dismissedTagChecks: z.array(dismissedTagCheckSchema).default([]),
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
    excludedServices: [],
    onlyServices:
      enabled.length > 0 ? enabled.map(({service}) => service) : null,
  };
}

export function isServiceExcluded(setting, service) {
  const onlyServices = setting?.onlyServices ?? null;
  return (
    (setting?.excludedServices ?? []).includes(service) ||
    (onlyServices !== null && !onlyServices.includes(service))
  );
}

export function listExcludedServices(setting, services) {
  return uniq([
    ...setting.excludedServices,
    ...services.filter(service => isServiceExcluded(setting, service)),
  ]);
}

export const updatesSettingsSchema = z
  .preprocess(
    value => migrateServiceEntries(value, toResourceSettings),
    z.object({
      resources: z.record(z.string(), resourceSchema).prefault({}),
    }),
  )
  .prefault({});

export function getResourceSettings(resources, key) {
  return resourceSchema.parse(resources?.[key] ?? {});
}
