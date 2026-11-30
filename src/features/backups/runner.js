import {lstat, mkdir, readdir, rm} from 'node:fs/promises';
import * as path from 'node:path';
import ms from 'ms';
import {resolveHostPath} from '../../lib/host-fs.js';
import {toIntervalMs} from '../../lib/settings-fields.js';
import {stageCoolifyBackups} from './coolify-staging.js';
import {describeError} from './file-walk.js';
import {evaluateHold} from './hold.js';
import {
  CACHEDIR_TAG,
  claimOwnedFolder,
  COOLIFY_DATA_PATH,
  ensureCacheDirTag,
  findReadyPathProblems,
  getReadyLayout,
  isInsidePath,
  toLocalPath,
} from './layout.js';
import {listOpenFilesChecked} from './open-files.js';
import {getServiceSettings} from './settings-schema.js';
import {
  discoverDatabases,
  toForeignResourcePaths,
  toMountSources,
} from './sqlite-discovery.js';
import {
  deleteExpiredSnapshots,
  getNewestSnapshotEpoch,
  isSnapshotDue,
  takeSnapshot,
} from './sqlite-snapshot.js';

export const RUN_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_STORED_ERRORS = 50;

export function groupServices(containers, {isVolumeScanEnabled = false} = {}) {
  const groups = new Map();
  for (const container of containers) {
    const group = groups.get(container.key) ?? {
      key: container.key,
      project: container.project,
      containers: [],
      sources: [],
    };
    group.containers.push(container);
    group.sources.push(
      ...toMountSources(container.mounts ?? [], {isVolumeScanEnabled}),
    );
    groups.set(container.key, group);
  }
  return groups;
}

function startRunTimer(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new Error(
          `The run took longer than ${ms(timeoutMs, {long: true})} and was stopped`,
        ),
      ),
    timeoutMs,
  );
  timer.unref?.();
  return {signal: controller.signal, stop: () => clearTimeout(timer)};
}

async function prepareWorkDir(fsRoot, layout) {
  const work = toLocalPath(fsRoot, layout.work);
  const ready = toLocalPath(fsRoot, layout.ready);
  await mkdir(ready, {recursive: true});
  await mkdir(work, {recursive: true, mode: 0o700});
  const entries = await readdir(work);
  if (entries.length > 0 && !entries.includes(CACHEDIR_TAG)) {
    throw new Error(
      `${layout.work} holds files this panel did not write, so it was left alone`,
    );
  }
  const [readyStats, workStats] = await Promise.all([
    lstat(ready),
    lstat(work),
  ]);
  if (!workStats.isDirectory() || readyStats.dev !== workStats.dev) {
    throw new Error(
      `${layout.work} must be a folder on the same filesystem as ${layout.ready}`,
    );
  }
  await ensureCacheDirTag(work);
  for (const entry of entries) {
    if (entry !== CACHEDIR_TAG) {
      await rm(path.join(work, entry), {recursive: true, force: true});
    }
  }
}

function toScanRecord(discovery, scannedAt) {
  return {
    databases: discovery.databases.map(database => database.path),
    scannedAt,
    scanError: discovery.errors.slice(0, MAX_STORED_ERRORS).join('\n'),
  };
}

function toIntervalSeconds(config) {
  const intervalMs = toIntervalMs(config.interval);
  if (intervalMs === null) {
    throw new Error(`Invalid interval "${config.interval}"`);
  }
  return Math.floor(intervalMs / 1000);
}

export function createBackupsRunner(deps) {
  const {fsRoot, now, readSettings, readState, patchState} = deps;
  const runTimeoutMs = deps.runTimeoutMs ?? RUN_TIMEOUT_MS;
  const resolvePath =
    deps.resolveHostPath ?? (hostPath => resolveHostPath(hostPath, {fsRoot}));

  async function resolveLayout(config) {
    const configured = findReadyPathProblems(config);
    if (configured.length > 0) {
      throw new Error(configured.join('; '));
    }
    const {isCoolifyStagingEnabled} = config;
    const [ready, coolifyBackupsPath, coolifyDataPath] = await Promise.all([
      resolvePath(config.readyPath),
      isCoolifyStagingEnabled ? resolvePath(config.coolifyBackupsPath) : null,
      resolvePath(COOLIFY_DATA_PATH),
    ]);
    const resolved = findReadyPathProblems({
      readyPath: ready,
      coolifyBackupsPath,
      coolifyDataPath,
      isCoolifyStagingEnabled,
    });
    if (resolved.length > 0) {
      throw new Error(
        `${resolved.join('; ')} once symlinks are followed (${ready})`,
      );
    }
    const layout = getReadyLayout(ready);
    const work = await resolvePath(layout.work);
    if (isInsidePath(work, ready) || isInsidePath(ready, work)) {
      throw new Error(`${layout.work} leads into the ready folder ${ready}`);
    }
    return {layout: {...layout, work}, coolifyBackupsPath};
  }

  async function discoverService(
    group,
    {layout, mountTable, projects, signal},
  ) {
    const resolved = await Promise.allSettled(
      group.sources.map(source => resolvePath(source)),
    );
    const errors = [];
    const sources = [];
    resolved.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        sources.push(outcome.value);
      } else {
        errors.push(
          `Mount ${group.sources[index]} skipped: ${describeError(outcome.reason)}`,
        );
      }
    });
    const discovery = await discoverDatabases({
      fsRoot,
      sources,
      excludedPaths: [
        layout.ready,
        layout.work,
        ...toForeignResourcePaths(group.project, projects),
      ],
      mountTable,
      signal,
    });
    return {
      databases: discovery.databases,
      errors: [...errors, ...discovery.errors],
    };
  }

  async function isDatabaseDue(context, databasePath, intervalS) {
    if (context.isForced) {
      return true;
    }
    const newestEpoch = await getNewestSnapshotEpoch({
      fsRoot,
      readyPath: context.layout.ready,
      databasePath,
    });
    return isSnapshotDue({newestEpoch, nowS: context.nowS, intervalS});
  }

  async function protectDatabase(context, databasePath, options) {
    const {config, intervalS, canSnapshot} = options;
    const {layout, nowS, isHeld, isWorkReady, signal} = context;
    signal.throwIfAborted();
    const snapshotArgs = {fsRoot, readyPath: layout.ready, databasePath};
    const result = {snapshot: null, errors: []};
    const isDue =
      canSnapshot && (await isDatabaseDue(context, databasePath, intervalS));
    if (isDue && !isWorkReady) {
      result.errors.push(`Snapshot of ${databasePath} skipped: no work folder`);
    } else if (isDue) {
      try {
        result.snapshot = await takeSnapshot({
          ...snapshotArgs,
          workPath: layout.work,
          nowS,
          signal,
          copyDatabase: deps.copyDatabase,
        });
      } catch (error) {
        result.errors.push(
          `Snapshot of ${databasePath} failed: ${describeError(error)}`,
        );
      }
    }
    if (!isHeld) {
      try {
        const retention = await deleteExpiredSnapshots({
          ...snapshotArgs,
          keepCount: config.keepCount,
          keepDays: config.keepDays,
        });
        result.errors.push(
          ...retention.errors.map(
            error => `Retention for ${databasePath}: ${error}`,
          ),
        );
      } catch (error) {
        result.errors.push(
          `Retention for ${databasePath} failed: ${describeError(error)}`,
        );
      }
    }
    return result;
  }

  function recordLastSnapshot(key, nowMs, {errors, snapshotCount}) {
    const hasErrors = errors.length > 0;
    return patchState({
      services: {
        [key]: {
          lastSnapshot: {
            at: nowMs,
            status: hasErrors ? 'error' : 'success',
            message: hasErrors
              ? errors.join('\n')
              : `${snapshotCount} snapshot${snapshotCount === 1 ? '' : 's'} taken`,
          },
        },
      },
    });
  }

  async function failServices(context, services, error, prefix) {
    context.runErrors.push(`${prefix}: ${describeError(error)}`);
    for (const [key] of services) {
      await recordLastSnapshot(key, context.nowMs, {
        errors: [describeError(error)],
        snapshotCount: 0,
      });
    }
  }

  async function needsDiscovery(context, savedPaths, intervalS) {
    if (context.isForced || savedPaths.length === 0) {
      return true;
    }
    const dues = await Promise.all(
      savedPaths.map(databasePath =>
        isDatabaseDue(context, databasePath, intervalS),
      ),
    );
    return dues.includes(true);
  }

  async function applySavedRetention(context, savedPaths, options, outcome) {
    for (const databasePath of savedPaths) {
      if (context.retainedPaths.has(databasePath)) {
        continue;
      }
      context.retainedPaths.add(databasePath);
      const result = await protectDatabase(context, databasePath, {
        ...options,
        canSnapshot: false,
      });
      outcome.hasAttempted ||= result.errors.length > 0;
      outcome.errors.push(...result.errors);
    }
  }

  async function snapshotServiceDatabases(context, key, config) {
    const {groups, seen, nowMs, signal} = context;
    const outcome = {errors: [], snapshotCount: 0, hasAttempted: false};
    signal.throwIfAborted();
    const group = groups.get(key);
    if (!group) {
      outcome.errors.push('No container of this service was found');
      return outcome;
    }
    const options = {config, intervalS: toIntervalSeconds(config)};
    const savedPaths = context.savedServices[key]?.databases ?? [];
    if (!(await needsDiscovery(context, savedPaths, options.intervalS))) {
      await applySavedRetention(context, savedPaths, options, outcome);
      return outcome;
    }
    const discovery = await discoverService(group, context);
    context.runErrors.push(
      ...discovery.errors.map(error => `${key}: ${error}`),
    );
    await patchState({
      services: {[key]: toScanRecord(discovery, nowMs)},
    });
    if (discovery.databases.length === 0) {
      outcome.errors.push('No SQLite database was found in its mounts');
    }
    for (const database of discovery.databases) {
      if (seen.has(database.key)) {
        continue;
      }
      seen.add(database.key);
      context.retainedPaths.add(database.path);
      const result = await protectDatabase(context, database.path, {
        ...options,
        canSnapshot: true,
      });
      outcome.hasAttempted ||=
        result.snapshot !== null || result.errors.length > 0;
      outcome.snapshotCount += result.snapshot === null ? 0 : 1;
      outcome.errors.push(...result.errors);
    }
    return outcome;
  }

  async function protectService(context, key, config) {
    let outcome;
    try {
      outcome = await snapshotServiceDatabases(context, key, config);
    } catch (error) {
      outcome = {
        errors: [describeError(error)],
        snapshotCount: 0,
        hasAttempted: true,
      };
    }
    if (outcome.hasAttempted || outcome.errors.length > 0) {
      await recordLastSnapshot(key, context.nowMs, outcome);
    }
    return outcome.errors.map(error => `${key}: ${error}`);
  }

  async function snapshotServices(context, services) {
    let containers;
    let mountTable;
    try {
      await claimOwnedFolder(
        toLocalPath(fsRoot, context.layout.sqlite),
        context.layout.sqlite,
      );
      [containers, mountTable] = await Promise.all([
        deps.listContainers(),
        deps.readMountTable(),
      ]);
    } catch (error) {
      await failServices(context, services, error, 'SQLite snapshots skipped');
      return;
    }
    const serviceContext = {
      ...context,
      groups: groupServices(containers, context),
      projects: containers.map(container => container.project),
      mountTable,
      seen: new Set(),
      retainedPaths: new Set(),
    };
    for (const [key, config] of services) {
      context.runErrors.push(
        ...(await protectService(serviceContext, key, config)),
      );
    }
  }

  async function stageCoolify(context, coolifyBackupsPath) {
    const {layout, isWorkReady, runErrors} = context;
    try {
      const staging = await stageCoolifyBackups({
        fsRoot,
        sourcePath: coolifyBackupsPath,
        readyPath: layout.coolify,
        nowMs: context.nowMs,
        isHeld: context.isHeld,
        signal: context.signal,
        listOpenFiles: () =>
          isWorkReady
            ? listOpenFilesChecked(
                deps.listOpenFiles,
                toLocalPath(fsRoot, layout.work),
              )
            : Promise.reject(
                new Error('no work folder for the open file check'),
              ),
      });
      runErrors.push(...staging.errors);
    } catch (error) {
      runErrors.push(`Coolify staging failed: ${describeError(error)}`);
    }
  }

  async function runSteps(context, {config, serviceKey}) {
    const services =
      serviceKey === null
        ? Object.entries(config.services).filter(
            ([, service]) => service.isEnabled,
          )
        : [[serviceKey, getServiceSettings(config.services, serviceKey)]];
    const isStaging = serviceKey === null && config.isCoolifyStagingEnabled;
    if (services.length === 0 && !isStaging) {
      return;
    }
    let resolved;
    try {
      resolved = await resolveLayout(config);
    } catch (error) {
      await failServices(context, services, error, 'Ready folder refused');
      return;
    }
    const {layout, coolifyBackupsPath} = resolved;
    let isWorkReady = true;
    try {
      await prepareWorkDir(fsRoot, layout);
    } catch (error) {
      isWorkReady = false;
      context.runErrors.push(`Work folder not ready: ${describeError(error)}`);
    }
    const stepContext = {
      ...context,
      layout,
      isWorkReady,
      isVolumeScanEnabled: config.isVolumeScanEnabled,
    };
    if (isStaging) {
      await stageCoolify(stepContext, coolifyBackupsPath);
    }
    if (services.length > 0) {
      await snapshotServices(stepContext, services);
    }
  }

  async function run({serviceKey = null, isForced = false} = {}) {
    const nowMs = now();
    const [config, current] = await Promise.all([readSettings(), readState()]);
    const hold = evaluateHold({
      lastRunAt: current.lastRunAt,
      lastFinishedAt: current.lastFinishedAt,
      holdUntil: current.holdUntil,
      nowMs,
    });
    await patchState({lastRunAt: nowMs, holdUntil: hold.holdUntil});
    const timer = startRunTimer(runTimeoutMs);
    const runErrors = [];
    const context = {
      nowMs,
      nowS: Math.floor(nowMs / 1000),
      isHeld: hold.isHeld,
      isForced,
      savedServices: current.services,
      signal: timer.signal,
      runErrors,
    };
    try {
      await runSteps(context, {config, serviceKey});
    } catch (error) {
      runErrors.push(describeError(error));
    } finally {
      timer.stop();
    }
    const finishedAt = now();
    await patchState({
      lastFinishedAt: finishedAt,
      ...(serviceKey === null && {
        lastRun: {
          startedAt: nowMs,
          finishedAt,
          errors: runErrors.slice(0, MAX_STORED_ERRORS),
        },
      }),
    });
    return {errors: runErrors, isHeld: hold.isHeld, hasGap: hold.hasGap};
  }

  async function scan({serviceKey = null} = {}) {
    const [config, containers, mountTable] = await Promise.all([
      readSettings(),
      deps.listContainers(),
      deps.readMountTable(),
    ]);
    const {layout} = await resolveLayout(config);
    const groups = [...groupServices(containers, config).values()].filter(
      group => serviceKey === null || group.key === serviceKey,
    );
    if (serviceKey !== null && groups.length === 0) {
      return {errors: [`${serviceKey}: the service is not running`]};
    }
    const timer = startRunTimer(runTimeoutMs);
    const discoveryContext = {
      layout,
      mountTable,
      projects: containers.map(container => container.project),
      signal: timer.signal,
    };
    const errors = [];
    try {
      for (const group of groups) {
        const discovery = await discoverService(group, discoveryContext);
        errors.push(...discovery.errors.map(error => `${group.key}: ${error}`));
        await patchState({
          services: {[group.key]: toScanRecord(discovery, now())},
        });
      }
    } finally {
      timer.stop();
    }
    return {errors};
  }

  return {run, scan};
}
