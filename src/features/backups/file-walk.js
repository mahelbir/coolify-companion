import {lstat, opendir, readdir, rmdir} from 'node:fs/promises';
import * as path from 'node:path';

export function describeError(error) {
  return error?.message ?? String(error);
}

export function toInodeKey(stats) {
  return `${stats.dev}:${stats.ino}`;
}

export function isVanishedError(error) {
  return error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
}

export function lstatOrNull(localPath) {
  return lstat(localPath, {bigint: true}).catch(error => {
    if (isVanishedError(error)) {
      return null;
    }
    throw error;
  });
}

export function untilAborted(promise, signal) {
  if (!signal) {
    return promise;
  }
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, {once: true});
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function isSpecialEntry(entry) {
  return (
    entry.isSymbolicLink() ||
    entry.isFIFO() ||
    entry.isSocket() ||
    entry.isBlockDevice() ||
    entry.isCharacterDevice()
  );
}

export async function* walkFiles(
  root,
  {
    shouldEnter = () => true,
    onError = () => {},
    visited = new Set(),
    signal,
  } = {},
) {
  const statOrReport = async entryPath => {
    try {
      return await untilAborted(lstatOrNull(entryPath), signal);
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      onError(entryPath, error);
      return null;
    }
  };
  const rootStats = await statOrReport(root);
  if (rootStats?.isFile()) {
    yield {localPath: root, stats: rootStats};
    return;
  }
  if (!rootStats?.isDirectory()) {
    return;
  }
  const pending = [{dir: root, stats: rootStats, context: undefined}];
  while (pending.length > 0) {
    signal?.throwIfAborted();
    const {dir, stats, context} = pending.pop();
    const key = toInodeKey(stats);
    if (visited.has(key)) {
      continue;
    }
    visited.add(key);
    const decision = shouldEnter(dir, stats, context);
    if (decision === false) {
      continue;
    }
    const childContext = decision === true ? context : decision;
    let handle;
    try {
      handle = await untilAborted(opendir(dir), signal);
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      onError(dir, error);
      continue;
    }
    try {
      while (true) {
        const entry = await untilAborted(handle.read(), signal);
        if (entry === null) {
          break;
        }
        const entryPath = path.join(dir, entry.name);
        if (isSpecialEntry(entry)) {
          continue;
        }
        const entryStats = await statOrReport(entryPath);
        if (entryStats?.isDirectory()) {
          pending.push({
            dir: entryPath,
            stats: entryStats,
            context: childContext,
          });
        } else if (entryStats?.isFile()) {
          yield {localPath: entryPath, stats: entryStats};
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      onError(dir, error);
    } finally {
      const closing = handle.close().catch(() => {});
      if (!signal?.aborted) {
        await closing;
      }
    }
  }
}

export async function hasFiles(root, ignoredNames = new Set()) {
  for await (const {localPath} of walkFiles(root)) {
    if (!(
      path.dirname(localPath) === root &&
      ignoredNames.has(path.basename(localPath))
    )) {
      return true;
    }
  }
  return false;
}

export async function removeEmptyDirs(root) {
  const entries = await readdir(root, {withFileTypes: true}).catch(error => {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const child = path.join(root, entry.name);
      await removeEmptyDirs(child);
      await rmdir(child).catch(error => {
        if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') {
          throw error;
        }
      });
    }
  }
}
