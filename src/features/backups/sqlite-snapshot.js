import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  unlink,
} from 'node:fs/promises';
import * as path from 'node:path';
import {Worker} from 'node:worker_threads';
import ms from 'ms';
import {describeError} from './file-walk.js';
import {
  getSnapshotDir,
  parseSnapshotName,
  toLocalPath,
  toSnapshotName,
} from './layout.js';

export const DUE_TOLERANCE_S = 10;
export const BUSY_TIMEOUT_MS = 60000;
export const SNAPSHOT_TIMEOUT_MS = 15 * 60 * 1000;
const SECONDS_PER_DAY = 24 * 60 * 60;
const SNAPSHOT_MODE = 0o600;
const WORKER_URL = new URL('./sqlite-snapshot-worker.js', import.meta.url);

export function copyDatabaseInWorker({
  source,
  target,
  signal,
  timeoutMs = SNAPSHOT_TIMEOUT_MS,
  busyTimeoutMs = BUSY_TIMEOUT_MS,
}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(WORKER_URL, {
      workerData: {source, target, busyTimeoutMs},
    });
    let result = null;
    let isSettled = false;
    const settle = (callback, value) => {
      if (isSettled) {
        return;
      }
      isSettled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      callback(value);
    };
    const stop = reason => {
      settle(reject, reason);
      worker.terminate().catch(() => {});
    };
    const timer = setTimeout(
      () =>
        stop(
          new Error(
            `The snapshot took longer than ${ms(timeoutMs, {long: true})} and was stopped`,
          ),
        ),
      timeoutMs,
    );
    const onAbort = () => stop(signal.reason);
    signal?.addEventListener('abort', onAbort, {once: true});
    worker.once('message', message => {
      result = message;
    });
    worker.once('error', error => settle(reject, error));
    worker.once('exit', code => {
      if (result !== null) {
        settle(resolve, result);
      } else {
        settle(
          reject,
          new Error(`The snapshot worker stopped with exit code ${code}`),
        );
      }
    });
  });
}

async function linkSnapshot(tempFile, snapshotPath) {
  try {
    await link(tempFile, snapshotPath);
  } catch (error) {
    if (error.code !== 'EEXIST' || !(await lstat(snapshotPath)).isFile()) {
      throw error;
    }
  }
}

export async function listSnapshots(localDir, databasePath) {
  const entries = await readdir(localDir, {withFileTypes: true}).catch(
    error => {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    },
  );
  return entries
    .filter(entry => entry.isFile())
    .map(entry => parseSnapshotName(entry.name, databasePath))
    .filter(Boolean)
    .sort((left, right) => right.epoch - left.epoch);
}

export function isSnapshotDue({newestEpoch, nowS, intervalS}) {
  return (
    newestEpoch === null || nowS - newestEpoch + DUE_TOLERANCE_S >= intervalS
  );
}

export function selectExpiredSnapshots(snapshots, {keepCount, keepDays}) {
  if ((keepCount <= 0 && keepDays <= 0) || snapshots.length <= 1) {
    return [];
  }
  const oldestAllowed = snapshots[0].epoch - keepDays * SECONDS_PER_DAY;
  return snapshots.filter(
    (snapshot, index) =>
      index > 0 &&
      ((keepCount > 0 && index >= keepCount) ||
        (keepDays > 0 && snapshot.epoch < oldestAllowed)),
  );
}

export async function takeSnapshot({
  fsRoot,
  readyPath,
  workPath,
  databasePath,
  nowS,
  signal,
  copyDatabase = copyDatabaseInWorker,
}) {
  const name = toSnapshotName(nowS, databasePath);
  const snapshotDir = toLocalPath(
    fsRoot,
    getSnapshotDir(readyPath, databasePath),
  );
  const tempDir = await mkdtemp(
    path.join(toLocalPath(fsRoot, workPath), 'snapshot-'),
  );
  try {
    const tempFile = path.join(tempDir, name);
    const {quickCheck} = await copyDatabase({
      source: toLocalPath(fsRoot, databasePath),
      target: tempFile,
      signal,
    });
    if (quickCheck !== 'ok') {
      throw new Error(`quick_check failed: ${quickCheck}`);
    }
    await chmod(tempFile, SNAPSHOT_MODE);
    await mkdir(snapshotDir, {recursive: true});
    await linkSnapshot(tempFile, path.join(snapshotDir, name));
    return {name};
  } finally {
    await rm(tempDir, {recursive: true, force: true});
  }
}

export async function deleteExpiredSnapshots({
  fsRoot,
  readyPath,
  databasePath,
  keepCount,
  keepDays,
  removeFile = unlink,
}) {
  const snapshotDir = toLocalPath(
    fsRoot,
    getSnapshotDir(readyPath, databasePath),
  );
  const expired = selectExpiredSnapshots(
    await listSnapshots(snapshotDir, databasePath),
    {keepCount, keepDays},
  );
  return deleteSnapshots(snapshotDir, expired, removeFile);
}

export async function deleteSnapshots(
  snapshotDir,
  snapshots,
  removeFile = unlink,
) {
  const deleted = [];
  const errors = [];
  for (const {name} of snapshots) {
    try {
      await removeFile(path.join(snapshotDir, name));
      deleted.push(name);
    } catch (error) {
      errors.push(`Cannot delete ${name}: ${describeError(error)}`);
    }
  }
  return {deleted, errors};
}

export async function getNewestSnapshotEpoch({
  fsRoot,
  readyPath,
  databasePath,
}) {
  const snapshots = await listSnapshots(
    toLocalPath(fsRoot, getSnapshotDir(readyPath, databasePath)),
    databasePath,
  );
  return snapshots[0]?.epoch ?? null;
}
