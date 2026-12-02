import {getResourceLinks, getResourceUuids} from '../../lib/coolify.js';
import {listCoolifyContainers} from '../../lib/docker.js';
import {HOST_ROOT} from '../../lib/host-fs.js';
import {
  patchSettings,
  patchState,
  settings,
  state,
} from '../../lib/settings.js';
import {readHostMountTable} from './mount-table.js';
import {runLsof} from './open-files.js';
import {createBackupsRunner} from './runner.js';
import {copyDatabaseInWorker} from './sqlite-snapshot.js';

export const backupsDeps = {
  fsRoot: HOST_ROOT,
  now: () => Date.now(),
  listContainers: async () =>
    (await listCoolifyContainers({isAll: true})).filter(
      container => !container.isPanel,
    ),
  listOpenFiles: () => runLsof(),
  readMountTable: () => readHostMountTable(HOST_ROOT),
  copyDatabase: copyDatabaseInWorker,
  getResourceLinks,
  getResourceUuids,
};

export function readBackupsSettings() {
  return settings.get('backups');
}

export function readBackupsState() {
  return state.get('backups');
}

export function patchBackupsState(patch) {
  return patchState({backups: patch});
}

export function getBackupsRunner() {
  return createBackupsRunner({
    ...backupsDeps,
    readSettings: readBackupsSettings,
    readState: readBackupsState,
    patchState: patchBackupsState,
    writeResourceSettings: (key, patch) =>
      patchSettings({backups: {resources: {[key]: patch}}}),
  });
}
