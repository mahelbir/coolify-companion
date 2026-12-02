import {rmdir} from 'node:fs/promises';
import * as path from 'node:path';
import {sortBy} from 'es-toolkit';
import {
  describeError,
  isVanishedError,
  lstatOrNull,
  walkFiles,
} from './file-walk.js';
import {
  getReadyLayout,
  getSnapshotDir,
  OWNER_MARKER,
  parseSnapshotName,
  toLocalPath,
} from './layout.js';
import {deleteSnapshots, listSnapshots} from './sqlite-snapshot.js';

const KEPT_FOLDER_CODES = new Set(['ENOTEMPTY', 'EEXIST']);
const DOCKER_VOLUME_PATH = /\/volumes\/[^/]+\/_data(?:\/|$)/;

export const LEFTOVER_HOLD_REASONS = Object.freeze({
  notRunning: 'Resource not running',
  volumeScanOff: 'Volume scan off',
});

function toHoldReason(databasePath, {notRunningPaths, isVolumeScanEnabled}) {
  if (notRunningPaths.has(databasePath)) {
    return LEFTOVER_HOLD_REASONS.notRunning;
  }
  if (!isVolumeScanEnabled && DOCKER_VOLUME_PATH.test(databasePath)) {
    return LEFTOVER_HOLD_REASONS.volumeScanOff;
  }
  return null;
}

function toSqliteFolder(fsRoot, readyPath) {
  const host = getReadyLayout(readyPath).sqlite;
  return {host, local: toLocalPath(fsRoot, host)};
}

async function isOwnedFolder(localDir) {
  const markerStats = await lstatOrNull(path.join(localDir, OWNER_MARKER));
  return markerStats?.isFile() ?? false;
}

async function removeEmptyFolders(localDir, sqliteFolder, removeDir) {
  for (
    let current = localDir;
    current.startsWith(`${sqliteFolder.local}${path.sep}`);
    current = path.dirname(current)
  ) {
    try {
      await removeDir(current);
    } catch (error) {
      if (KEPT_FOLDER_CODES.has(error.code) || isVanishedError(error)) {
        return [];
      }
      const hostPath = path.posix.join(
        sqliteFolder.host,
        path.relative(sqliteFolder.local, current),
      );
      return [`Cannot remove ${hostPath}: ${describeError(error)}`];
    }
  }
  return [];
}

export async function findLeftoverSnapshots({
  fsRoot,
  readyPath,
  managedPaths,
  notRunningPaths,
  isVolumeScanEnabled,
}) {
  const sqliteDir = toSqliteFolder(fsRoot, readyPath).local;
  if (!(await isOwnedFolder(sqliteDir))) {
    return [];
  }
  const managedDatabasePaths = new Set(managedPaths);
  const holdContext = {
    notRunningPaths: new Set(notRunningPaths),
    isVolumeScanEnabled,
  };
  const leftovers = new Map();
  for await (const {localPath} of walkFiles(sqliteDir)) {
    const snapshotDir = path.dirname(localPath);
    const databasePath = path.posix.join(
      '/',
      path.relative(sqliteDir, snapshotDir),
    );
    const snapshot = parseSnapshotName(path.basename(localPath), databasePath);
    if (
      snapshot === null ||
      snapshotDir === sqliteDir ||
      managedDatabasePaths.has(databasePath)
    ) {
      continue;
    }
    const leftover = leftovers.get(databasePath);
    leftovers.set(databasePath, {
      databasePath,
      snapshotCount: (leftover?.snapshotCount ?? 0) + 1,
      newestSnapshotAt: Math.max(
        leftover?.newestSnapshotAt ?? 0,
        snapshot.epoch * 1000,
      ),
      holdReason: toHoldReason(databasePath, holdContext),
    });
  }
  return sortBy([...leftovers.values()], ['databasePath']);
}

export async function deleteLeftoverSnapshots({
  fsRoot,
  readyPath,
  databasePath,
  removeDir = rmdir,
}) {
  const snapshotDir = toLocalPath(
    fsRoot,
    getSnapshotDir(readyPath, databasePath),
  );
  const snapshotDeletion = await deleteSnapshots(
    snapshotDir,
    await listSnapshots(snapshotDir, databasePath),
  );
  const folderErrors = await removeEmptyFolders(
    snapshotDir,
    toSqliteFolder(fsRoot, readyPath),
    removeDir,
  );
  return {
    ...snapshotDeletion,
    errors: [...snapshotDeletion.errors, ...folderErrors],
  };
}
