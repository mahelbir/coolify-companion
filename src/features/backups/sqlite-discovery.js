import {constants} from 'node:fs';
import {open, stat} from 'node:fs/promises';
import * as path from 'node:path';
import {fileTypeFromBuffer} from 'file-type';
import {
  describeError,
  isVanishedError,
  lstatOrNull,
  toInodeKey,
  untilAborted,
  walkFiles,
} from './file-walk.js';
import {
  COOLIFY_DATA_PATH,
  isInsidePath,
  normalizeHostPath,
  toLocalPath,
} from './layout.js';
import {isSkippedFilesystem} from './mount-table.js';

export const SQLITE_MIN_BYTES = 100;
const HEADER_BYTES = 4100;
const SQLITE_MIME = 'application/x-sqlite3';
const MAX_REPORTED_ERRORS = 20;
const HEADER_READ_FLAGS =
  constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

export async function isSqliteFile(localPath) {
  const handle = await open(localPath, HEADER_READ_FLAGS);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      return false;
    }
    const buffer = Buffer.alloc(HEADER_BYTES);
    const {bytesRead} = await handle.read(buffer, 0, HEADER_BYTES, 0);
    const type = await fileTypeFromBuffer(buffer.subarray(0, bytesRead));
    return type?.mime === SQLITE_MIME;
  } finally {
    await handle.close();
  }
}

const BIND_MOUNT = 'bind';
const VOLUME_MOUNT = 'volume';
const HOST_ROOT_PATH = '/';
const RUNTIME_DATA_PATHS = Object.freeze([
  '/var/lib/docker/overlay2',
  '/var/lib/docker/image',
  '/var/lib/docker/containers',
  '/var/lib/docker/buildkit',
  '/var/lib/containerd',
]);

const COOLIFY_RESOURCE_FOLDERS = Object.freeze([
  'applications',
  'services',
  'databases',
]);
const PROJECT_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

export function toForeignResourcePaths(project, projects) {
  return [...new Set(projects)]
    .filter(other => other !== project && PROJECT_NAME_PATTERN.test(other))
    .flatMap(other =>
      COOLIFY_RESOURCE_FOLDERS.map(folder =>
        path.posix.join(COOLIFY_DATA_PATH, folder, other),
      ),
    );
}

export function toMountSources(mounts, {isVolumeScanEnabled = false} = {}) {
  const scannedTypes = new Set(
    isVolumeScanEnabled ? [BIND_MOUNT, VOLUME_MOUNT] : [BIND_MOUNT],
  );
  return mounts
    .filter(
      mount =>
        scannedTypes.has(mount?.Type) && typeof mount.Source === 'string',
    )
    .map(mount => mount.Source)
    .filter(source => path.posix.isAbsolute(source))
    .map(normalizeHostPath)
    .filter(source => source !== HOST_ROOT_PATH);
}

async function loadExcludedKeys(fsRoot, excludedPaths) {
  const stats = await Promise.all(
    excludedPaths.map(excluded =>
      lstatOrNull(toLocalPath(fsRoot, excluded)).catch(() => null),
    ),
  );
  return new Set(stats.filter(Boolean).map(toInodeKey));
}

async function loadCoolifyKey(fsRoot) {
  const stats = await stat(toLocalPath(fsRoot, COOLIFY_DATA_PATH)).catch(
    () => null,
  );
  return stats?.isDirectory() ? toInodeKey(stats) : null;
}

export async function discoverDatabases({
  fsRoot,
  sources,
  excludedPaths,
  mountTable,
  signal,
}) {
  const excluded = [...excludedPaths, ...RUNTIME_DATA_PATHS].map(
    normalizeHostPath,
  );
  const [excludedKeys, coolifyKey] = await Promise.all([
    loadExcludedKeys(fsRoot, excluded),
    loadCoolifyKey(fsRoot),
  ]);
  const isExcluded = hostPath =>
    excluded.some(item => isInsidePath(hostPath, item));
  const toHost = localPath =>
    path.posix.join('/', path.relative(fsRoot, localPath));
  const found = new Map();
  const errors = [];
  const report = (where, error) => {
    if (!isVanishedError(error) && errors.length < MAX_REPORTED_ERRORS) {
      errors.push(`Cannot read ${toHost(where)}: ${describeError(error)}`);
    }
  };
  const visited = new Set();
  for (const source of [...new Set(sources.map(normalizeHostPath))]) {
    if (isExcluded(source) || isSkippedFilesystem(mountTable.typeAt(source))) {
      continue;
    }
    const root = toLocalPath(fsRoot, source);
    const walk = walkFiles(root, {
      visited,
      signal,
      onError: report,
      shouldEnter: (dir, stats, inheritedType) => {
        const hostDir = toHost(dir);
        const key = toInodeKey(stats);
        if (
          isExcluded(hostDir) ||
          excludedKeys.has(key) ||
          (dir !== root && key === coolifyKey)
        ) {
          return false;
        }
        const fsType =
          mountTable.mountTypeOf(hostDir) ??
          inheritedType ??
          mountTable.typeAt(hostDir);
        return isSkippedFilesystem(fsType) ? false : fsType;
      },
    });
    for await (const {localPath, stats} of walk) {
      const key = toInodeKey(stats);
      const hostPath = toHost(localPath);
      if (
        found.has(key) ||
        stats.size < SQLITE_MIN_BYTES ||
        isExcluded(hostPath)
      ) {
        continue;
      }
      try {
        if (await untilAborted(isSqliteFile(localPath), signal)) {
          found.set(key, hostPath);
        }
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        report(localPath, error);
      }
    }
  }
  const databases = [...found].map(([key, hostPath]) => ({
    key,
    path: hostPath,
  }));
  databases.sort((left, right) => left.path.localeCompare(right.path));
  return {databases, errors};
}
