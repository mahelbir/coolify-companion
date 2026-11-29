import {FileSettingsStore, Settings} from '@mahelbir/settings';
import {z} from 'zod';
import {updatesSettingsSchema} from '../features/updates/settings-schema.js';
import {updatesStateSchema} from '../features/updates/state-schema.js';
import {createLogger} from './logger.js';
import {ensurePrivateFile, getDataFilePath} from './storage.js';

const logger = createLogger('settings');

export const settingsSchema = z.object({
  coolify: z
    .object({
      apiToken: z.string().trim().default(''),
    })
    .prefault({}),
  updates: updatesSettingsSchema,
});

export const stateSchema = z.object({
  updates: updatesStateSchema,
});

function createSettings(name, schema) {
  return new Settings({
    store: new FileSettingsStore(ensurePrivateFile(getDataFilePath(name))),
    schema,
    onError: error => logger.error({err: error}, `${name} error`),
  });
}

export const settings = createSettings('settings.json', settingsSchema);

export const state = createSettings('state.json', stateSchema);

export async function patchSettings(params) {
  await settings.patch(params);
  await settings.reload();
}

export async function patchState(params) {
  await state.patch(params);
  await state.reload();
}
