import {constants} from 'node:fs';
import {lstat, mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import * as path from 'node:path';

const TAG_WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_NOFOLLOW;
const TAG_READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW;
const MARKER_WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_EXCL |
  constants.O_NOFOLLOW;

export const CACHEDIR_TAG = 'CACHEDIR.TAG';
export const CACHEDIR_TAG_SIGNATURE =
  'Signature: 8a477f597d28d172789f06886806bc55';
export const OWNER_MARKER = '.coolify-companion';
const OWNER_MARKER_TEXT =
  'Coolify Companion manages this folder and deletes files in it.\n';
export const COOLIFY_DATA_PATH = '/data/coolify';
export const COOLIFY_BACKUPS_PATH = path.posix.join(
  COOLIFY_DATA_PATH,
  'backups',
);
const COOLIFY_FOLDER = 'coolify';
const SQLITE_FOLDER = 'sqlite';
const SNAPSHOT_NAME = /^(\d+)-(.+)$/;

export function normalizeHostPath(hostPath) {
  return path.posix.resolve('/', String(hostPath));
}

export function toLocalPath(fsRoot, hostPath) {
  return path.join(fsRoot, normalizeHostPath(hostPath));
}

export function isInsidePath(child, parent) {
  const relative = path.posix.relative(parent, child);
  return (
    relative === '' ||
    (!relative.startsWith('../') &&
      relative !== '..' &&
      !path.posix.isAbsolute(relative))
  );
}

export function findReadyPathProblems({
  readyPath,
  coolifyBackupsPath = COOLIFY_BACKUPS_PATH,
  coolifyDataPath = COOLIFY_DATA_PATH,
  isCoolifyStagingEnabled,
}) {
  const ready = normalizeHostPath(readyPath);
  const problems = [];
  if (ready === '/') {
    problems.push('The ready folder cannot be the root folder');
  } else if (isInsidePath(normalizeHostPath(coolifyDataPath), ready)) {
    problems.push(
      `The ready folder cannot be Coolify's data folder or a folder that holds it`,
    );
  }
  if (!isCoolifyStagingEnabled) {
    return problems;
  }
  const backups = normalizeHostPath(coolifyBackupsPath);
  if (isInsidePath(ready, backups) || isInsidePath(backups, ready)) {
    problems.push(
      'The ready folder and the Coolify backups folder must not contain each other',
    );
  }
  return problems;
}

export async function claimOwnedFolder(localDir, hostDir) {
  const stats = await lstat(localDir).catch(error => {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (stats === null) {
    await mkdir(localDir, {recursive: true});
  } else if (!stats.isDirectory()) {
    throw new Error(`${hostDir} is not a folder, so it was left alone`);
  }
  const entries = await readdir(localDir);
  if (entries.includes(OWNER_MARKER)) {
    const markerStats = await lstat(path.join(localDir, OWNER_MARKER));
    if (markerStats.isFile()) {
      return;
    }
  } else if (entries.length === 0) {
    await writeFile(path.join(localDir, OWNER_MARKER), OWNER_MARKER_TEXT, {
      mode: 0o644,
      flag: MARKER_WRITE_FLAGS,
    });
    return;
  }
  throw new Error(
    `${hostDir} holds files this panel did not write, so it was left alone. Empty it or choose another ready folder.`,
  );
}

export function getReadyLayout(readyPath) {
  const ready = normalizeHostPath(readyPath);
  return {
    ready,
    coolify: path.posix.join(ready, COOLIFY_FOLDER),
    sqlite: path.posix.join(ready, SQLITE_FOLDER),
    work: path.posix.join(
      path.posix.dirname(ready),
      `.${path.posix.basename(ready)}-work`,
    ),
  };
}

export function getSnapshotDir(readyPath, databaseHostPath) {
  return path.posix.join(
    getReadyLayout(readyPath).sqlite,
    normalizeHostPath(databaseHostPath),
  );
}

export function toSnapshotName(epochSeconds, databaseHostPath) {
  return `${epochSeconds}-${path.posix.basename(databaseHostPath)}`;
}

export function parseSnapshotName(name, databaseHostPath) {
  const match = SNAPSHOT_NAME.exec(name);
  const epoch = Number(match?.[1]);
  return match && name === toSnapshotName(epoch, databaseHostPath)
    ? {name, epoch}
    : null;
}

export async function ensureCacheDirTag(localDir) {
  const tagPath = path.join(localDir, CACHEDIR_TAG);
  const content = await readFile(tagPath, {
    encoding: 'utf8',
    flag: TAG_READ_FLAGS,
  }).catch(error => {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (content?.startsWith(CACHEDIR_TAG_SIGNATURE)) {
    return;
  }
  await writeFile(tagPath, `${CACHEDIR_TAG_SIGNATURE}\n`, {
    mode: 0o644,
    flag: TAG_WRITE_FLAGS,
  });
}
