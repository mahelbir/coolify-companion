import {isPlainObject, minBy} from 'es-toolkit';
import {z} from 'zod';
import {intervalField, toIntervalMs} from '../../lib/settings-fields.js';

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

function migrateServiceSettings(value) {
  if (
    !isPlainObject(value) ||
    value.resources !== undefined ||
    !isPlainObject(value.services)
  ) {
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
  const resources = Object.fromEntries(
    [...byProject].map(([project, services]) => [
      project,
      toResourceSettings(services),
    ]),
  );
  return {...value, resources};
}

export const updatesSettingsSchema = z
  .preprocess(
    migrateServiceSettings,
    z.object({
      resources: z.record(z.string(), resourceSchema).prefault({}),
    }),
  )
  .prefault({});

export function getResourceSettings(resources, key) {
  return resourceSchema.parse(resources?.[key] ?? {});
}
