import {link, mkdir, unlink} from 'node:fs/promises';
import * as path from 'node:path';
import {
  describeError,
  hasFiles,
  lstatOrNull,
  removeEmptyDirs,
  toInodeKey,
  walkFiles,
} from './file-walk.js';
import {
  CACHEDIR_TAG,
  claimOwnedFolder,
  ensureCacheDirTag,
  OWNER_MARKER,
  toLocalPath,
} from './layout.js';

export const QUIET_PERIOD_MS = 30 * 60 * 1000;
const TAG_NAMES = new Set([CACHEDIR_TAG]);
const SKIPPED_NAMES = new Set([CACHEDIR_TAG, OWNER_MARKER]);
const MARKER_NAMES = new Set([OWNER_MARKER]);

function isSameFile(left, right) {
  return (
    left !== null && right !== null && toInodeKey(left) === toInodeKey(right)
  );
}

async function findCandidates({source, ready, nowMs, quietMs, signal, errors}) {
  const candidates = [];
  const walk = walkFiles(source.local, {
    signal,
    onError: (where, error) =>
      errors.push(
        `Cannot read ${source.toHost(where)}: ${describeError(error)}`,
      ),
  });
  for await (const {localPath, stats} of walk) {
    const relative = path.relative(source.local, localPath);
    if (
      SKIPPED_NAMES.has(relative) ||
      Number(stats.mtimeMs) > nowMs - quietMs
    ) {
      continue;
    }
    const copy = await lstatOrNull(path.join(ready.local, relative));
    if (!isSameFile(stats, copy)) {
      candidates.push(relative);
    }
  }
  return candidates;
}

async function stageFile({source, ready, relative, openKeys, staged, errors}) {
  const sourceFile = path.join(source.local, relative);
  const target = path.join(ready.local, relative);
  const sourceStats = await lstatOrNull(sourceFile);
  if (!sourceStats?.isFile() || openKeys.has(toInodeKey(sourceStats))) {
    return;
  }
  const existing = await lstatOrNull(target);
  if (existing !== null) {
    if (!isSameFile(sourceStats, existing)) {
      errors.push(
        `${ready.toHost(target)} already exists, skipped ${source.toHost(sourceFile)}`,
      );
    }
    return;
  }
  try {
    await mkdir(path.dirname(target), {recursive: true});
    await link(sourceFile, target);
    staged.push(relative);
  } catch (error) {
    if ((await lstatOrNull(sourceFile).catch(() => sourceStats)) !== null) {
      errors.push(
        `Cannot link ${source.toHost(sourceFile)}: ${describeError(error)}`,
      );
    }
  }
}

function toFolder(fsRoot, hostPath) {
  const local = toLocalPath(fsRoot, hostPath);
  return {
    host: hostPath,
    local,
    toHost: localPath =>
      path.posix.join(hostPath, path.relative(local, localPath)),
  };
}

async function stageNewBackups({
  source,
  ready,
  nowMs,
  listOpenFiles,
  quietMs,
  signal,
}) {
  const errors = [];
  const staged = [];
  const candidates = await findCandidates({
    source,
    ready,
    nowMs,
    quietMs,
    signal,
    errors,
  });
  if (candidates.length === 0) {
    return {staged, errors};
  }
  let openKeys;
  try {
    openKeys = await listOpenFiles();
  } catch (error) {
    errors.push(`Coolify staging stopped: ${describeError(error)}`);
    return {staged, errors};
  }
  for (const relative of candidates) {
    signal?.throwIfAborted();
    await stageFile({source, ready, relative, openKeys, staged, errors});
  }
  return {staged, errors};
}

async function deleteOrphanCopies({source, ready, signal}) {
  const errors = [];
  const deleted = [];
  if (!(await hasFiles(ready.local, MARKER_NAMES))) {
    return {deleted, errors, isSkipped: false};
  }
  if (!(await hasFiles(source.local, TAG_NAMES))) {
    return {deleted, errors, isSkipped: true};
  }
  const copies = [];
  const walk = walkFiles(ready.local, {
    signal,
    onError: (where, error) =>
      errors.push(
        `Cannot read ${ready.toHost(where)}: ${describeError(error)}`,
      ),
  });
  for await (const {localPath, stats} of walk) {
    const relative = path.relative(ready.local, localPath);
    if (relative !== OWNER_MARKER) {
      copies.push({relative, stats});
    }
  }
  if (errors.length > 0) {
    return {deleted, errors, isSkipped: true};
  }
  for (const {relative, stats} of copies) {
    signal?.throwIfAborted();
    const original = await lstatOrNull(path.join(source.local, relative)).catch(
      () => undefined,
    );
    if (original === undefined || isSameFile(stats, original)) {
      continue;
    }
    const copy = path.join(ready.local, relative);
    try {
      await unlink(copy);
      deleted.push(relative);
    } catch (error) {
      errors.push(
        `Cannot delete ${ready.toHost(copy)}: ${describeError(error)}`,
      );
    }
  }
  try {
    await removeEmptyDirs(ready.local);
  } catch (error) {
    errors.push(
      `Cannot remove empty folders in ${ready.host}: ${describeError(error)}`,
    );
  }
  return {deleted, errors, isSkipped: false};
}

export async function stageCoolifyBackups({
  fsRoot,
  sourcePath,
  readyPath,
  nowMs,
  isHeld,
  listOpenFiles,
  quietMs = QUIET_PERIOD_MS,
  signal,
}) {
  const source = toFolder(fsRoot, sourcePath);
  const ready = toFolder(fsRoot, readyPath);
  const empty = {staged: [], deleted: [], isOrphanCheckSkipped: true};
  const sourceStats = await lstatOrNull(source.local).catch(() => null);
  if (!sourceStats?.isDirectory()) {
    return {
      ...empty,
      errors: [`Coolify backups folder ${sourcePath} not found`],
    };
  }
  const errors = [];
  try {
    await ensureCacheDirTag(source.local);
  } catch (error) {
    errors.push(
      `Cannot write ${CACHEDIR_TAG} in ${sourcePath}: ${describeError(error)}`,
    );
  }
  try {
    await claimOwnedFolder(ready.local, readyPath);
  } catch (error) {
    errors.push(`Coolify staging stopped: ${describeError(error)}`);
    return {...empty, errors};
  }
  const staging = await stageNewBackups({
    source,
    ready,
    nowMs,
    listOpenFiles,
    quietMs,
    signal,
  });
  errors.push(...staging.errors);
  const orphans = isHeld
    ? {deleted: [], errors: [], isSkipped: true}
    : await deleteOrphanCopies({source, ready, signal});
  errors.push(...orphans.errors);
  return {
    staged: staging.staged,
    deleted: orphans.deleted,
    isOrphanCheckSkipped: orphans.isSkipped,
    errors,
  };
}
